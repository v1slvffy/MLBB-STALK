import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import zlib from "node:zlib";
import { randomBytes, randomUUID, createHmac } from "node:crypto";

export const SdpType = {
  Int: 0,
  Neg: 1,
  Float: 2,
  Double: 3,
  String: 4,
  List: 5,
  Map: 6,
  Struct: 7,
  End: 8,
} as const;

export interface SdpNode {
  tag: number;
  type: number;
  v?: bigint | number;
  raw?: Buffer;
  items?: SdpNode[];
  entries?: [SdpNode, SdpNode][];
  fields?: SdpNode[];
}

export class MlbbError extends Error {
  status?: number;
  constructor(message: string, opts: { status?: number } = {}) {
    super(message);
    this.name = "MlbbError";
    this.status = opts.status;
  }
}

function readVar(buf: Buffer, pos: number): { value: bigint; next: number } {
  let value = 0n;
  let shift = 0n;
  for (;;) {
    if (pos >= buf.length) throw new MlbbError("truncated varint");
    const byte = buf[pos++];
    value |= BigInt(byte & 0x7f) << shift;
    if (!(byte & 0x80)) break;
    shift += 7n;
    if (shift > 70n) throw new MlbbError("varint too long");
  }
  return { value, next: pos };
}

function writeVar(value: number | bigint): Buffer {
  let v = BigInt(value);
  if (v < 0n) throw new MlbbError("writeVar: negative");
  const bytes: number[] = [];
  do {
    let byte = Number(v & 0x7fn);
    v >>= 7n;
    if (v !== 0n) byte |= 0x80;
    bytes.push(byte);
  } while (v !== 0n);
  return Buffer.from(bytes);
}

function readHead(buf: Buffer, pos: number): { type: number; tag: number; next: number } {
  const byte = buf[pos++];
  const type = byte >> 4;
  let tag = byte & 15;
  if (tag === 15) {
    const r = readVar(buf, pos);
    tag = Number(r.value);
    pos = r.next;
  }
  return { type, tag, next: pos };
}

function writeHead(tag: number, type: number): Buffer {
  if (tag < 15) return Buffer.from([(type << 4) | tag]);
  return Buffer.concat([Buffer.from([(type << 4) | 15]), writeVar(tag)]);
}

function decodeNode(buf: Buffer, pos: number): [SdpNode, number] {
  const head = readHead(buf, pos);
  let p = head.next;
  const { tag, type } = head;
  switch (type) {
    case SdpType.Int: {
      const r = readVar(buf, p);
      return [{ tag, type, v: r.value }, r.next];
    }
    case SdpType.Neg: {
      const r = readVar(buf, p);
      return [{ tag, type, v: -r.value }, r.next];
    }
    case SdpType.Float:
      return [{ tag, type, v: buf.readFloatLE(p) }, p + 4];
    case SdpType.Double:
      return [{ tag, type, v: buf.readDoubleLE(p) }, p + 8];
    case SdpType.String: {
      const r = readVar(buf, p);
      const len = Number(r.value);
      return [
        { tag, type, raw: Buffer.from(buf.subarray(r.next, r.next + len)) },
        r.next + len,
      ];
    }
    case SdpType.List: {
      const r = readVar(buf, p);
      p = r.next;
      const items: SdpNode[] = [];
      for (let i = 0n; i < r.value; i++) {
        const [item, next] = decodeNode(buf, p);
        items.push(item);
        p = next;
      }
      return [{ tag, type, items }, p];
    }
    case SdpType.Map: {
      const r = readVar(buf, p);
      p = r.next;
      const entries: [SdpNode, SdpNode][] = [];
      for (let i = 0n; i < r.value; i++) {
        const [k, afterK] = decodeNode(buf, p);
        const [val, afterV] = decodeNode(buf, afterK);
        entries.push([k, val]);
        p = afterV;
      }
      return [{ tag, type, entries }, p];
    }
    case SdpType.Struct: {
      const fields: SdpNode[] = [];
      for (;;) {
        if (p >= buf.length) throw new MlbbError("unclosed struct");
        if (buf[p] >> 4 === SdpType.End) {
          p = readHead(buf, p).next;
          break;
        }
        const [field, next] = decodeNode(buf, p);
        fields.push(field);
        p = next;
      }
      return [{ tag, type, fields }, p];
    }
    case SdpType.End:
      return [{ tag, type }, p];
    default:
      throw new MlbbError(`unknown SDP type ${type}`);
  }
}

export function decodeSdp(buf: Buffer): SdpNode[] {
  const nodes: SdpNode[] = [];
  let pos = 0;
  while (pos < buf.length) {
    const [node, next] = decodeNode(buf, pos);
    nodes.push(node);
    pos = next;
  }
  return nodes;
}

function encodeNode(node: SdpNode): Buffer {
  const head = writeHead(node.tag, node.type);
  switch (node.type) {
    case SdpType.Int:
      return Buffer.concat([head, writeVar(BigInt(node.v ?? 0))]);
    case SdpType.Neg:
      return Buffer.concat([head, writeVar(-BigInt(node.v ?? 0))]);
    case SdpType.Float: {
      const b = Buffer.alloc(4);
      b.writeFloatLE(Number(node.v ?? 0));
      return Buffer.concat([head, b]);
    }
    case SdpType.Double: {
      const b = Buffer.alloc(8);
      b.writeDoubleLE(Number(node.v ?? 0));
      return Buffer.concat([head, b]);
    }
    case SdpType.String: {
      const raw = node.raw ?? Buffer.alloc(0);
      return Buffer.concat([head, writeVar(raw.length), raw]);
    }
    case SdpType.List: {
      const items = node.items ?? [];
      return Buffer.concat([head, writeVar(items.length), ...items.map(encodeNode)]);
    }
    case SdpType.Map: {
      const entries = node.entries ?? [];
      return Buffer.concat([
        head,
        writeVar(entries.length),
        ...entries.flatMap(([k, v]) => [encodeNode(k), encodeNode(v)]),
      ]);
    }
    case SdpType.Struct:
      return Buffer.concat([
        head,
        ...(node.fields ?? []).map(encodeNode),
        writeHead(0, SdpType.End),
      ]);
    case SdpType.End:
      return head;
    default:
      throw new MlbbError(`unknown SDP type ${node.type}`);
  }
}

export function encodeSdp(nodes: SdpNode[]): Buffer {
  return Buffer.concat(nodes.map(encodeNode));
}

export function sdpTag(fields: SdpNode[] | undefined, tag: number): SdpNode | null {
  if (!Array.isArray(fields)) return null;
  return fields.find((f) => f.tag === tag) ?? null;
}

export function sdpInt(fields: SdpNode[] | undefined, tag: number, fallback = 0): number {
  const node = sdpTag(fields, tag);
  if (!node || (node.type !== SdpType.Int && node.type !== SdpType.Neg)) return fallback;
  return Number(node.v);
}

export function sdpBig(fields: SdpNode[] | undefined, tag: number, fallback = "0"): string {
  const node = sdpTag(fields, tag);
  if (!node || (node.type !== SdpType.Int && node.type !== SdpType.Neg)) return fallback;
  return String(node.v);
}

export function sdpText(fields: SdpNode[] | undefined, tag: number): string | null {
  const node = sdpTag(fields, tag);
  if (!node || node.type !== SdpType.String) return null;
  return (node.raw ?? Buffer.alloc(0)).toString("utf8");
}

export function setSdp(fields: SdpNode[], tag: number, value: number | bigint | string): void {
  const node = sdpTag(fields, tag);
  if (!node) throw new MlbbError(`template field ${tag} is missing`);
  delete node.items;
  delete node.entries;
  delete node.fields;
  if (typeof value === "string") {
    node.type = SdpType.String;
    node.raw = Buffer.from(value, "utf8");
    delete node.v;
  } else {
    const v = BigInt(value);
    node.type = v < 0n ? SdpType.Neg : SdpType.Int;
    node.v = v;
    delete node.raw;
  }
}

function fieldsOf(node: SdpNode | null | undefined): SdpNode[] {
  return node && node.type === SdpType.Struct ? node.fields ?? [] : [];
}

export function sdpPlain(node: SdpNode | null | undefined): unknown {
  if (!node) return null;
  switch (node.type) {
    case SdpType.Int:
    case SdpType.Neg:
      return String(node.v);
    case SdpType.Float:
    case SdpType.Double:
      return Number(node.v);
    case SdpType.String:
      return (node.raw ?? Buffer.alloc(0)).toString("utf8");
    case SdpType.List:
      return (node.items ?? []).map(sdpPlain);
    case SdpType.Map:
      return (node.entries ?? []).map(([k, v]) => [sdpPlain(k), sdpPlain(v)]);
    case SdpType.Struct: {
      const out: Record<number, unknown> = {};
      for (const f of node.fields ?? []) out[f.tag] = sdpPlain(f);
      return out;
    }
    default:
      return null;
  }
}

const i32 = (tag: number, v: number | bigint): SdpNode =>
  BigInt(v) < 0n ? { tag, type: SdpType.Neg, v: BigInt(v) } : { tag, type: SdpType.Int, v: BigInt(v) };
const str = (tag: number, s: string): SdpNode => ({
  tag,
  type: SdpType.String,
  raw: Buffer.from(s, "utf8"),
});
const bytes = (tag: number, raw: Buffer): SdpNode => ({ tag, type: SdpType.String, raw });
const struct = (tag: number, fields: SdpNode[]): SdpNode => ({ tag, type: SdpType.Struct, fields });
const list = (tag: number, items: SdpNode[]): SdpNode => ({ tag, type: SdpType.List, items });

interface GuestIdentity {
  gpsAdid: string;
  androidId: string;
  deviceUniqueId: string;
  dsid: string;
  dsidHash: string;
  installId: string;
  andId: string;
  hex32: () => string;
  hex16: () => string;
}

function newIdentity(): GuestIdentity {
  const hex = (n: number) => randomBytes(Math.ceil(n / 2)).toString("hex").slice(0, n);
  const gpsAdid = randomUUID();
  const androidId = hex(16);
  const deviceUniqueId = hex(32);
  return {
    gpsAdid,
    androidId,
    deviceUniqueId,
    dsid: `${hex(8)}-${hex(4)}-1${hex(3)}-3${hex(3)}-${hex(12)}`,
    dsidHash: hex(32),
    installId: randomUUID(),
    andId: `and_${deviceUniqueId}${androidId}${gpsAdid}`,
    hex32: () => hex(32),
    hex16: () => hex(16),
  };
}

function deviceStruct(tag: number, id: GuestIdentity, withEmpty: boolean): SdpNode {
  const fields: SdpNode[] = [str(0, "android")];
  if (withEmpty) fields.push(str(1, ""), str(2, ""));
  fields.push(str(3, id.gpsAdid), str(4, id.androidId), str(5, id.dsid), str(6, id.dsidHash));
  if (withEmpty) fields.push(str(7, ""), str(8, ""));
  return struct(tag, fields);
}

const CLIENT_VERSION = process.env.MLBB_CLIENT_VERSION || "2.2.38.1258.1";
const CLIENT_VERSION_NEW = CLIENT_VERSION;
const SERVER_VERSION_FALLBACK = "2.2.38.1258.1";
const ENGINE_VERSION = "2019-2.01.0057.07";
const DEVICE_MODEL = "Xiaomi 21081111RG-ARM64";
const AVATAR_CDN = "https://akmpicture.youngjoygame.com";

function buildLoginInner(id: GuestIdentity): Buffer {
  const opaque = encodeSdp([
    struct(0, [
      struct(0, [i32(1, 1), str(3, "0"), str(4, "0")]),
      bytes(1, randomBytes(37)),
      str(2, randomBytes(20).toString("hex")),
    ]),
  ]).toString("base64");

  const nested = encodeSdp([
    struct(0, [
      str(0, id.andId),
      str(1, `gps_adid=${id.gpsAdid}&android_id=${id.androidId}&device_unique_id=${id.deviceUniqueId}`),
      str(2, CLIENT_VERSION),
      str(3, "and_usa"),
      str(4, "en"),
      i32(5, 2),
      str(9, "US"),
      str(13, ENGINE_VERSION),
      str(
        14,
        `gps_adid=${id.gpsAdid}&android_id=${id.androidId}&idfa=&idfv=&os_version=13&device_name=21081111RG&issimulator=0`,
      ),
      {
        tag: 15,
        type: SdpType.Map,
        entries: [[str(0, "idfa"), str(0, id.gpsAdid)]],
      },
      struct(16, [i32(0, -1), str(1, "build_brand=Redmi&build_device=merlinx&loginsvip=&countries=4")]),
      deviceStruct(19, id, false),
      str(20, id.andId),
      str(21, id.deviceUniqueId),
      str(22, "aosp_merlinx"),
      str(23, "en"),
      i32(24, 101),
      i32(25, 1),
      str(26, opaque),
      str(27, id.hex32()),
      i32(28, 182),
      i32(29, 5),
      str(36, id.installId),
      str(37, "182"),
      i32(38, 90),
      str(42, id.hex32()),
      i32(44, 4),
    ]),
  ]);
  return encodeSdp([struct(0, [i32(0, 1), i32(1, 1), bytes(5, nested)])]);
}

const UPGRADE_FLAGS = [
  '44_resourcemanage?{"group_tag":"control"}',
  '422_cplusdownload?{"group_tag":"control"}',
  "70_prod_mlbbrec_observe_20260325?",
  "70_prod_mlbbrec_buy_filter_strategy_20260326?",
  "70_prod_mlbbrec_minibuy_filter_strategy_20260326?",
  "60_SeasonHeroPool_2?",
  "dispatcher_882_old?",
  "88_enter_battle_cory_2?control",
  "882_ai_recommandation_pro?",
  "88_enter_battle_cory_4?",
  "16_mola_old1?",
  "16_pss_version1_houyangyang?",
  "16_ai_recommandation_onlym2_oldplayer?test1",
  "16_SeasonHeroPool?",
  "16_LowResOrder_new0928?test2",
  "16_reddots1?",
  "16_enter_battle_cory?",
  "16_LoginTimeOptimize?",
  "16_LowResOrder_new1020?",
  "16_LowResOrder_new1112?",
];

interface AuthResult {
  account: number;
  sessionKey: string;
  ip: string | null;
  zoneId: number;
  serverVersion: string | null;
  host: string;
  port: number;
}

function buildCheckUpgrade(id: GuestIdentity, auth: Omit<AuthResult, "host" | "port" | "serverVersion">): Buffer {
  return encodeSdp([
    struct(0, [
      i32(0, auth.account),
      str(1, auth.sessionKey),
      str(2, CLIENT_VERSION),
      i32(5, auth.zoneId),
      str(6, "and_usa"),
      str(10, auth.ip ?? ""),
      i32(11, 1543443539),
      i32(12, 1),
      str(13, "US"),
      i32(15, 89),
      i32(17, 2),
      str(18, "ID"),
      list(19, UPGRADE_FLAGS.map((f) => str(0, f))),
      str(20, id.hex32()),
      i32(21, 182),
      i32(22, 90),
      i32(23, 2),
      i32(24, 1),
    ]),
    { tag: 0, type: SdpType.End },
  ]);
}

function buildNetConnect(id: GuestIdentity, auth: AuthResult): Buffer {
  const version = auth.serverVersion ?? SERVER_VERSION_FALLBACK;
  return encodeSdp([
    struct(0, [
      i32(0, auth.account),
      str(1, auth.sessionKey),
      i32(2, auth.zoneId),
      str(4, auth.serverVersion ?? CLIENT_VERSION_NEW),
      i32(6, 2),
      str(7, auth.ip ?? ""),
      str(8, String(100000000 + Math.floor(Math.random() * 900000000))),
      str(9, "ID"),
      str(10, id.hex16()),
      str(11, version),
      str(13, "and_usa"),
      str(14, DEVICE_MODEL),
      str(15, id.andId),
      str(17, auth.serverVersion ?? CLIENT_VERSION),
      str(18, ""),
      str(19, id.androidId),
      deviceStruct(20, id, true),
      i32(23, 183),
      str(24, ""),
      str(25, id.installId),
      str(26, "183"),
    ]),
    { tag: 0, type: SdpType.End },
  ]);
}

function buildRoleInit(id: GuestIdentity, auth: AuthResult): Buffer {
  return encodeSdp([
    struct(0, [
      i32(0, 101),
      str(1, "and_usa"),
      i32(2, 2),
      str(3, DEVICE_MODEL),
      str(4, "en"),
      i32(5, 2000000),
      i32(6, 3741),
      str(7, "ID"),
      str(8, id.andId),
      str(9, "1872,864"),
      str(10, id.androidId),
      str(11, ""),
      str(12, ""),
      str(13, id.gpsAdid),
      str(15, "Android OS 13;TQ3A.250106.003.S3"),
      str(16, "2019-2.01.0056.08"),
      str(17, "PT. Eka Mas Republik"),
      str(18, ""),
      str(19, ""),
      i32(20, 4),
      i32(21, 2),
      i32(22, 1),
      str(23, ""),
      str(24, "2019"),
      struct(25, [
        str(0, "Xiaomi 21081111RG"),
        str(1, "Hardware\t: MT6769Z"),
        str(2, "Mali-G52"),
        i32(3, 3741),
        i32(4, 1),
      ]),
      str(26, randomBytes(67).toString("base64").replace(/=+$/, "")),
      str(27, auth.serverVersion ?? CLIENT_VERSION_NEW),
      str(28, auth.serverVersion ?? SERVER_VERSION_FALLBACK),
      str(29, id.androidId),
      str(30, id.deviceUniqueId),
      str(31, id.dsidHash),
      i32(32, 1),
      deviceStruct(33, id, true),
      str(34, "com.mobile.legends"),
      struct(36, []),
      i32(37, 1),
      str(38, id.hex32()),
      i32(39, 1794382154),
      i32(40, 183),
      str(42, ""),
      str(43, id.installId),
      str(44, "183"),
      list(49, [str(0, "System_SurpriseCard"), str(0, "System_MainInterface2024")]),
      i32(50, 2),
      i32(51, 721),
      str(52, id.hex32()),
      str(54, ""),
      i32(58, 2),
      str(59, ""),
      str(60, ""),
      str(62, ""),
      i32(63, 1),
    ]),
    { tag: 0, type: SdpType.End },
  ]);
}

function buildProfileQuery(roleId: number, zoneId: number): Buffer {
  return encodeSdp([
    struct(0, [i32(0, roleId), i32(1, zoneId)]),
    { tag: 0, type: SdpType.End },
  ]);
}

function buildBattleData(roleId: number, zoneId: number): Buffer {
  return encodeSdp([
    struct(0, [i32(0, roleId), i32(1, zoneId), str(12, "")]),
    { tag: 0, type: SdpType.End },
  ]);
}

export interface AuthBundle {
  version: 1;
  clientVersion: string | null;
  authHost: string;
  authPort: number;
  zoneId: number | null;
  extractedAt: string;
  loginInnerB64: string;
  checkUpgradeBodyB64?: string;
  netConnectBodyB64?: string;
  roleInitBodyB64?: string;
}

interface TcpSeg {
  seq: number;
  data: Buffer;
}

interface TcpStream {
  src: string;
  sport: number;
  dst: string;
  dport: number;
  c2s: TcpSeg[];
  s2c: TcpSeg[];
  lastOrder: number;
}

function reassembleTcp(segs: TcpSeg[]): Buffer {
  if (!segs.length) return Buffer.alloc(0);
  const base = segs[0].seq;
  const sorted = [...segs].sort((a, b) => ((a.seq - base) >>> 0) - ((b.seq - base) >>> 0));
  const out: Buffer[] = [];
  let cursor = 0;
  for (const s of sorted) {
    const rel = (s.seq - base) >>> 0;
    if (rel + s.data.length <= cursor) continue;
    const skip = rel < cursor ? cursor - rel : 0;
    out.push(s.data.subarray(skip));
    cursor = rel + s.data.length;
  }
  return Buffer.concat(out);
}

function parsePcapPackets(buf: Buffer): Buffer[] {
  if (buf.length < 24) throw new MlbbError("PCAP file too small");
  const magicLE = buf.readUInt32LE(0);
  const packets: Buffer[] = [];
  if (magicLE === 0xa1b2c3d4 || magicLE === 0xa1b23c4d) {
    let off = 24;
    while (off + 16 <= buf.length) {
      const inclLen = buf.readUInt32LE(off + 8);
      off += 16;
      if (off + inclLen > buf.length) break;
      packets.push(buf.subarray(off, off + inclLen));
      off += inclLen;
    }
    return packets;
  }
  if (magicLE === 0xd4c3b2a1 || magicLE === 0x4d3cb2a1) {
    let off = 24;
    while (off + 16 <= buf.length) {
      const inclLen = buf.readUInt32BE(off + 8);
      off += 16;
      if (off + inclLen > buf.length) break;
      packets.push(buf.subarray(off, off + inclLen));
      off += inclLen;
    }
    return packets;
  }
  if (magicLE === 0x0a0d0d0a) {
    let off = 0;
    while (off + 12 <= buf.length) {
      const blockType = buf.readUInt32LE(off);
      const blockLen = buf.readUInt32LE(off + 4);
      if (blockLen < 12 || off + blockLen > buf.length) break;
      if (blockType === 6 && off + 28 <= buf.length) {
        const capLen = buf.readUInt32LE(off + 20);
        if (off + 28 + capLen <= off + blockLen) {
          packets.push(buf.subarray(off + 28, off + 28 + capLen));
        }
      }
      off += blockLen;
    }
    return packets;
  }
  throw new MlbbError("unsupported PCAP format (expected libpcap or pcapng)");
}

function extractIpOffset(d: Buffer): number {
  if (d.length < 20) return -1;
  const v0 = d[0] >> 4;
  if (v0 === 4) return 0;
  if (d.length >= 34 && d.readUInt16BE(12) === 0x0800) return 14;
  if (d.length >= 36 && d.readUInt16BE(14) === 0x0800) return 16;
  return -1;
}

function ip4Text(b: Buffer, o: number): string {
  return `${b[o]}.${b[o + 1]}.${b[o + 2]}.${b[o + 3]}`;
}

function extractZstdPayloads(streamBuf: Buffer): Buffer[] {
  const out: Buffer[] = [];
  let pos = 0;
  while (pos + 4 <= streamBuf.length) {
    if (streamBuf[pos] !== 0x10) break;
    const total = (streamBuf[pos + 1] << 16) | (streamBuf[pos + 2] << 8) | streamBuf[pos + 3];
    if (total < 4 || pos + total > streamBuf.length) break;
    try {
      out.push(zstdDecompress(streamBuf.subarray(pos + 4, pos + total)));
    } catch {
      break;
    }
    pos += total;
  }
  return out;
}

function extractLobbyBodyFromC2S(c2s: Buffer, targetOpcode: number): Buffer | null {
  let pos = 0;
  while (pos + 8 <= c2s.length) {
    const len = c2s.readUInt32BE(pos);
    if (len < 8 || pos + len > c2s.length) break;
    const op = c2s.readUInt32BE(pos + 4);
    if (op === targetOpcode) {
      const f = readZoneFrame(c2s.subarray(pos, pos + len));
      if (f) return Buffer.from(f.body);
    }
    pos += len;
  }
  return null;
}

export function extractAuthFromPcap(pcapPath: string): AuthBundle {
  const raw = fs.readFileSync(pcapPath);
  const packets = parsePcapPackets(raw);
  const streams = new Map<string, TcpStream>();
  let order = 0;

  for (const d of packets) {
    const ipOff = extractIpOffset(d);
    if (ipOff < 0 || ipOff + 20 > d.length) continue;
    const ihl = (d[ipOff] & 0x0f) * 4;
    const totalLen = d.readUInt16BE(ipOff + 2);
    if (d[ipOff + 9] !== 6) continue;
    const tcpOff = ipOff + ihl;
    if (tcpOff + 20 > d.length) continue;
    const sport = d.readUInt16BE(tcpOff);
    const dport = d.readUInt16BE(tcpOff + 2);
    const seq = d.readUInt32BE(tcpOff + 4);
    const dataOff = ((d[tcpOff + 12] >> 4) & 0x0f) * 4;
    const payloadStart = tcpOff + dataOff;
    const ipEnd = Math.min(d.length, ipOff + totalLen);
    if (payloadStart >= ipEnd) continue;
    const payload = Buffer.from(d.subarray(payloadStart, ipEnd));

    const src = ip4Text(d, ipOff + 12);
    const dst = ip4Text(d, ipOff + 16);
    const fwd = `${src}:${sport}->${dst}:${dport}`;
    const rev = `${dst}:${dport}->${src}:${sport}`;
    let st = streams.get(fwd);
    let isC2S = true;
    if (!st) {
      st = streams.get(rev);
      if (st) {
        isC2S = false;
      } else {
        st = { src, sport, dst, dport, c2s: [], s2c: [], lastOrder: 0 };
        streams.set(fwd, st);
      }
    }
    st.lastOrder = ++order;
    (isC2S ? st.c2s : st.s2c).push({ seq, data: payload });
  }

  interface AuthCand {
    order: number;
    dst: string;
    dport: number;
    loginInner: Buffer;
    checkUpgradeBody?: Buffer;
    account: number;
    zoneId: number | null;
    clientVersion: string | null;
  }

  const authCands: AuthCand[] = [];
  const lobbyStreams: { order: number; c2s: Buffer; netConnect: Buffer; roleInit?: Buffer; account: number; zoneId: number }[] = [];

  for (const st of streams.values()) {
    if (st.dport === AUTH_PORT) {
      const c2s = reassembleTcp(st.c2s);
      const s2c = reassembleTcp(st.s2c);
      const cFrames = extractZstdPayloads(c2s);
      const sFrames = extractZstdPayloads(s2c);
      if (!cFrames.length || !sFrames.length) continue;
      try {
        const loginOuter = fieldsOf(sdpTag(decodeSdp(cFrames[0]), 0));
        const loginNestedRaw = sdpTag(loginOuter, 5)?.raw;
        if (!loginNestedRaw) continue;
        const loginNested = fieldsOf(sdpTag(decodeSdp(loginNestedRaw), 0));
        const clientVersion = sdpText(loginNested, 2);

        const replyFrame = parseInner(sFrames[0]);
        if (replyFrame.opcode !== OP.AuthSc) continue;
        const replyFields = fieldsOf(sdpTag(decodeSdp(replyFrame.body), 0));
        const account = sdpInt(replyFields, 0);
        const sessionKey = sdpText(replyFields, 1);
        const zoneStruct = sdpTag(replyFields, 2);
        const zoneId = zoneStruct ? sdpInt(zoneStruct.fields, 0) : null;
        if (!account || !sessionKey) continue;

        let checkUpgradeBody: Buffer | undefined;
        for (const cf of cFrames.slice(1)) {
          try {
            const parsed = parseInner(cf);
            if (parsed.opcode === OP.Upgrade) {
              checkUpgradeBody = Buffer.from(parsed.body);
              break;
            }
          } catch {}
        }
        authCands.push({
          order: st.lastOrder,
          dst: st.dst,
          dport: st.dport,
          loginInner: Buffer.from(cFrames[0]),
          checkUpgradeBody,
          account,
          zoneId,
          clientVersion,
        });
      } catch {}
    } else if (st.dport >= 30000 && st.dport <= 30999 && st.dport !== 30220) {
      const c2s = reassembleTcp(st.c2s);
      const netConnect = extractLobbyBodyFromC2S(c2s, OP.Connect);
      if (!netConnect) continue;
      const roleInit = extractLobbyBodyFromC2S(c2s, OP.Role) ?? undefined;
      try {
        const nf = fieldsOf(sdpTag(decodeSdp(netConnect), 0));
        const account = sdpInt(nf, 0);
        const zoneId = sdpInt(nf, 2);
        lobbyStreams.push({ order: st.lastOrder, c2s, netConnect, roleInit, account, zoneId });
      } catch {}
    }
  }

  if (!authCands.length) {
    throw new MlbbError(`no successful MLBB auth (:30021) stream found in ${pcapPath}`);
  }
  authCands.sort((a, b) => b.order - a.order);
  const chosen = authCands[0];

  const matchingLobby =
    lobbyStreams
      .filter((l) => l.account === chosen.account || (chosen.zoneId && l.zoneId === chosen.zoneId))
      .sort((a, b) => b.order - a.order)[0] ??
    lobbyStreams.sort((a, b) => b.order - a.order)[0];

  return {
    version: 1,
    clientVersion: chosen.clientVersion,
    authHost: AUTH_HOST,
    authPort: AUTH_PORT,
    zoneId: chosen.zoneId,
    extractedAt: new Date().toISOString(),
    loginInnerB64: chosen.loginInner.toString("base64"),
    checkUpgradeBodyB64: chosen.checkUpgradeBody?.toString("base64"),
    netConnectBodyB64: matchingLobby?.netConnect.toString("base64"),
    roleInitBodyB64: matchingLobby?.roleInit?.toString("base64"),
  };
}

export function saveAuthBundle(filePath: string, bundle: AuthBundle): void {
  fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(bundle, null, 2) + "\n", { mode: 0o600 });
}

export function loadAuthBundleFile(filePath: string): AuthBundle {
  const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as AuthBundle;
  if (!parsed || typeof parsed.loginInnerB64 !== "string") {
    throw new MlbbError(`invalid auth bundle file: ${filePath}`);
  }
  return parsed;
}

export function listDefaultPcaps(cwd = process.cwd()): string[] {
  const dir = path.join(cwd, "captures");
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => /\.(pcap|pcapng)$/i.test(f))
    .map((f) => {
      const full = path.join(dir, f);
      return { full, mtime: fs.statSync(full).mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime)
    .map((x) => x.full);
}

export function findDefaultPcap(cwd = process.cwd()): string | null {
  return listDefaultPcaps(cwd)[0] ?? null;
}

function setSdpIfPresent(fields: SdpNode[], tag: number, value: number | bigint | string): void {
  if (sdpTag(fields, tag)) setSdp(fields, tag, value);
}

function patchCheckUpgradeTemplate(
  templateB64: string,
  auth: Omit<AuthResult, "host" | "port" | "serverVersion">,
): Buffer {
  const nodes = decodeSdp(Buffer.from(templateB64, "base64"));
  const fields = fieldsOf(sdpTag(nodes, 0));
  setSdpIfPresent(fields, 0, auth.account);
  setSdpIfPresent(fields, 1, auth.sessionKey);
  setSdpIfPresent(fields, 5, auth.zoneId);
  if (auth.ip) setSdpIfPresent(fields, 10, auth.ip);
  return encodeSdp(nodes);
}

function patchNetConnectTemplate(templateB64: string, auth: AuthResult): Buffer {
  const nodes = decodeSdp(Buffer.from(templateB64, "base64"));
  const fields = fieldsOf(sdpTag(nodes, 0));
  setSdpIfPresent(fields, 0, auth.account);
  setSdpIfPresent(fields, 1, auth.sessionKey);
  setSdpIfPresent(fields, 2, auth.zoneId);
  if (auth.ip) setSdpIfPresent(fields, 7, auth.ip);
  setSdpIfPresent(fields, 8, String(100000000 + Math.floor(Math.random() * 900000000)));
  if (auth.serverVersion) {
    setSdpIfPresent(fields, 4, auth.serverVersion);
    setSdpIfPresent(fields, 11, auth.serverVersion);
    setSdpIfPresent(fields, 17, auth.serverVersion);
  }
  return encodeSdp(nodes);
}

function patchRoleInitTemplate(templateB64: string, auth: AuthResult): Buffer {
  const nodes = decodeSdp(Buffer.from(templateB64, "base64"));
  const fields = fieldsOf(sdpTag(nodes, 0));
  if (auth.serverVersion) {
    setSdpIfPresent(fields, 27, auth.serverVersion);
    setSdpIfPresent(fields, 28, auth.serverVersion);
  }
  return encodeSdp(nodes);
}

function buildHistoryQuery(roleId: number, zoneId: number): Buffer {
  return encodeSdp([
    struct(0, [i32(0, zoneId), i32(1, roleId)]),
    { tag: 0, type: SdpType.End },
  ]);
}

function buildSearchQuery(query: string): Buffer {
  return encodeSdp([
    struct(0, [str(0, query)]),
    { tag: 0, type: SdpType.End },
  ]);
}

function buildAlbumQuery(roleId: number, zoneId: number): Buffer {
  return encodeSdp([
    struct(0, [struct(0, [i32(0, zoneId), i32(1, roleId)])]),
    { tag: 0, type: SdpType.End },
  ]);
}

const OP = {
  AuthSc: 0x70000201,
  Upgrade: 0x70000501,
  UpgradeSc: 0x70000601,
  Connect: 0x7000914e,
  ConnectSc: 0x7000924e,
  Role: 0x7000f54e,
  RoleSc: 0x7000f64e,
  Profile: 0x70009f4f,
  ProfileSc: 0x7000a04f,
  Career: 0x7000a14f,
  CareerSc: 0x7000b04f,
  Search: 0x70009157,
  SearchSc: 0x70009257,
  Presence: 0x7000ea59,
  PresenceSc: 0x7000eb59,
  Album: 0x7000ddc9,
  AlbumSc: 0x7000dec9,
  Stats: 0x7000d694,
  StatsSc: 0x7000d794,
  History: 0x7000d895,
  HistorySc: 0x7000d995,
} as const;

const AUTH_HOST = "login.ml.youngjoygame.com";
const AUTH_PORT = 30021;
const MARKER = 69;

function zstdCompress(buf: Buffer): Buffer {
  const fn = (zlib as any).zstdCompressSync;
  if (typeof fn !== "function") throw new MlbbError("runtime tanpa zstd (butuh Node 22+/Bun baru)");
  return fn(buf);
}
function zstdDecompress(buf: Buffer): Buffer {
  const fn = (zlib as any).zstdDecompressSync;
  if (typeof fn !== "function") throw new MlbbError("runtime tanpa zstd (butuh Node 22+/Bun baru)");
  return fn(buf);
}

function authWrap(inner: Buffer): Buffer {
  const compressed = zstdCompress(inner);
  const total = compressed.length + 4;
  const header = Buffer.alloc(4);
  header[0] = 0x10;
  header[1] = (total >>> 16) & 0xff;
  header[2] = (total >>> 8) & 0xff;
  header[3] = total & 0xff;
  return Buffer.concat([header, compressed]);
}

function innerFrame(opcode: number, seq: number, body: Buffer): Buffer {
  const header = Buffer.alloc(6);
  header.writeUInt32BE(opcode >>> 0, 0);
  header[4] = seq & 255;
  header[5] = MARKER;
  return Buffer.concat([header, writeVar(body.length - 1), body]);
}

interface Frame {
  opcode: number;
  body: Buffer;
  length?: number;
}

function parseInner(buf: Buffer): Frame & { consumed: number } {
  const opcode = buf.readUInt32BE(0);
  for (let i = 4; i < Math.min(buf.length - 1, 24); i++) {
    if (buf[i] !== MARKER && buf[i] !== MARKER + 1) continue;
    const r = readVar(buf, i + 1);
    const end = r.next + Number(r.value) + 1;
    if (end <= buf.length) {
      return { opcode, body: buf.subarray(r.next, end), consumed: end };
    }
  }
  throw new MlbbError("cannot parse game auth frame");
}

function pushInnerFrames(buf: Buffer, push: (f: Frame) => void): void {
  let rest = buf;
  while (rest.length >= 7) {
    if (rest[0] !== 0x70) {
      const zone = readZoneFrame(rest);
      if (zone) {
        push({ opcode: zone.opcode, body: zone.body });
        rest = rest.subarray(zone.length);
        continue;
      }
    }
    let frame: (Frame & { consumed: number }) | null = null;
    try {
      frame = parseInner(rest);
    } catch {
      frame = null;
    }
    if (!frame) {
      const zone = readZoneFrame(rest);
      if (!zone) {
        if (process.env.MLBB_DEBUG) console.error("raw-frame len", rest.length);
        return;
      }
      push({ opcode: zone.opcode, body: zone.body });
      rest = rest.subarray(zone.length);
      continue;
    }
    push({ opcode: frame.opcode, body: frame.body });
    rest = rest.subarray(frame.consumed);
  }
}

function zoneFrame(opcode: number, seq: number, msgId: number, body: Buffer, flag = 0): Buffer {
  const payload = Buffer.concat([
    Buffer.from([seq & 255]),
    flag ? Buffer.concat([Buffer.from([flag & 255]), writeVar(msgId)]) : writeVar(msgId),
    Buffer.from([MARKER]),
    writeVar(body.length - 1),
    body,
  ]);
  const header = Buffer.alloc(8);
  header.writeUInt32BE(payload.length + 8, 0);
  header.writeUInt32BE(opcode >>> 0, 4);
  return Buffer.concat([header, payload]);
}

function readZoneFrame(buf: Buffer): (Frame & { length: number }) | null {
  if (buf.length < 9) return null;
  const total = buf.readUInt32BE(0);
  if (total < 9 || total > buf.length) return null;
  const opcode = buf.readUInt32BE(4);
  let pos = 8;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      pos = readVar(buf, pos).next;
    } catch {
      return null;
    }
    if (pos < total && (buf[pos] === MARKER || buf[pos] === MARKER + 1)) {
      const r = readVar(buf, pos + 1);
      if (r.next + Number(r.value) + 1 === total) {
        return { length: total, opcode, body: buf.subarray(r.next, total) };
      }
    }
  }
  return { length: total, opcode, body: buf.subarray(9, total) };
}

class SocketLink {
  private socket: net.Socket | null = null;
  private buffer = Buffer.alloc(0);
  private frames: Frame[] = [];
  private waiters: { resolve: (f: Frame) => void; reject: (e: Error) => void }[] = [];

  constructor(
    private host: string,
    private port: number,
    private timeout: number,
    private label: string,
  ) {}

  open(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.socket = net.connect({ host: this.host, port: this.port });
      this.socket.setNoDelay(true);
      this.socket.once("connect", resolve);
      this.socket.once("error", reject);
      this.socket.on("data", (chunk) => this.receive(chunk));
      this.socket.on("close", () => {
        while (this.waiters.length) {
          this.waiters.shift()!.reject(new MlbbError(`${this.label} connection closed`));
        }
      });
    });
  }

  private receive(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      if (this.buffer.length >= 4 && this.buffer[0] === 0x10) {
        const total =
          (this.buffer[1] << 16) | (this.buffer[2] << 8) | this.buffer[3];
        if (total < 4 || this.buffer.length < total) return;
        const plain = zstdDecompress(this.buffer.subarray(4, total));
        this.buffer = this.buffer.subarray(total);
        pushInnerFrames(plain, (f) => this.push(f));
        continue;
      }
      const frame = readZoneFrame(this.buffer);
      if (!frame) return;
      this.buffer = this.buffer.subarray(frame.length);
      this.push(frame);
    }
  }

  private push(frame: Frame): void {
    const waiter = this.waiters.shift();
    if (waiter) waiter.resolve(frame);
    else this.frames.push(frame);
  }

  private read(timeout = this.timeout): Promise<Frame> {
    const queued = this.frames.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise((resolve, reject) => {
      const waiter = {
        resolve: (f: Frame) => {
          clearTimeout(timer);
          resolve(f);
        },
        reject,
      };
      const timer = setTimeout(() => {
        const idx = this.waiters.indexOf(waiter);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new MlbbError(`${this.label} server did not respond`, { status: 408 }));
      }, timeout);
      this.waiters.push(waiter);
    });
  }

  async expect(opcode: number, timeout = this.timeout): Promise<Frame> {
    const deadline = Date.now() + timeout;
    for (;;) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new MlbbError(
          `${this.label} server did not answer opcode 0x${opcode.toString(16)}`,
          { status: 408 },
        );
      }
      const frame = await this.read(remaining);
      if (frame.opcode === opcode) return frame;
      if (process.env.MLBB_DEBUG) {
        console.error("skip opcode", frame.opcode.toString(16), "len", frame.body.length);
      }
    }
  }

  writeRaw(buf: Buffer): void {
    this.socket?.write(buf);
  }

  close(): void {
    this.socket?.destroy();
    this.socket = null;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const RANK_GROUPS = [
  { name: "Warrior", start: 1, end: 10, divisions: 3 },
  { name: "Elite", start: 11, end: 25, divisions: 3 },
  { name: "Master", start: 26, end: 45, divisions: 4 },
  { name: "Grandmaster", start: 46, end: 75, divisions: 5 },
  { name: "Epic", start: 76, end: 105, divisions: 5 },
  { name: "Legend", start: 106, end: 135, divisions: 5 },
  { name: "Mythic", start: 136, end: 160, divisions: 0 },
  { name: "Mythical Honor", start: 161, end: 185, divisions: 0 },
  { name: "Mythical Glory", start: 186, end: 235, divisions: 0 },
  { name: "Glorious Mythic", start: 236, end: 9999, divisions: 0 },
];
const DIVISIONS: Record<number, string[]> = {
  3: ["III", "II", "I"],
  4: ["IV", "III", "II", "I"],
  5: ["V", "IV", "III", "II", "I"],
};

export interface Rank {
  level: number;
  name: string;
  division: string | null;
  fullName: string;
}

export function rankOf(level: number): Rank | null {
  const n = Number(level);
  if (!Number.isFinite(n) || n <= 0) return null;
  const group = RANK_GROUPS.find((g) => n >= g.start && n <= g.end);
  if (!group) return { level: n, name: "Unranked", division: null, fullName: "Unranked" };
  if (!group.divisions) return { level: n, name: group.name, division: null, fullName: group.name };
  const span = (group.end - group.start + 1) / group.divisions;
  const idx = Math.min(group.divisions - 1, Math.floor((n - group.start) / span));
  const division = DIVISIONS[group.divisions][idx];
  return { level: n, name: group.name, division, fullName: `${group.name} ${division}` };
}

function isoFromSeconds(sec: number): string | null {
  return Number.isFinite(sec) && sec > 0 ? new Date(sec * 1000).toISOString() : null;
}

const COLLECTION_QUALITY: Record<number, string> = {
  1: "common",
  2: "exceptional",
  3: "deluxe",
  4: "exquisite",
  5: "grand",
  6: "legend",
};

const COLLECTOR_TIERS = [
  "Amateur Collector",
  "Junior Collector",
  "Senior Collector",
  "Expert Collector",
  "Renowned Collector",
  "Exalted Collector",
  "Mega Collector",
];
const COLLECTOR_DIVS = ["V", "IV", "III", "II", "I"];

export function collectorTierOf(level: number): string | null {
  const n = Number(level);
  if (!Number.isFinite(n) || n < 0) return null;
  if (n === 0) return "Unranked Collector";
  if (n >= 36) return "World Collector";
  const tierIdx = Math.floor((n - 1) / 5);
  const divIdx = (n - 1) % 5;
  const tier = COLLECTOR_TIERS[tierIdx];
  return tier ? `${tier} ${COLLECTOR_DIVS[divIdx]}` : `Collector Lv.${n}`;
}

const AFFINITY_RELATIONS: Record<number, string> = {
  1: "partner",
  2: "bros",
  3: "besties",
  4: "confidant",
};

export interface SkinMeta {
  skinId: number;
  heroId: number | null;
  skinIndex: number | null;
  isPainted: boolean;
  heroName?: string;
  heroIcon?: string | null;
  heroPortrait?: string | null;
  skinName?: string | null;
  skinSeries?: string | null;
  skinImage?: string | null;
  skinRelease?: string | null;
}

export function decodeSkinId(skinId: number): SkinMeta {
  const n = Number(skinId);
  if (!Number.isSafeInteger(n) || n <= 0) {
    return { skinId: n, heroId: null, skinIndex: null, isPainted: false };
  }
  const s = String(n);
  let isPainted = false;
  let base = n;
  if (s.startsWith("6") && (s.length === 6 || s.length === 8)) {
    isPainted = true;
    base = Number(s.slice(1, -1));
  }
  if (base >= 1000 && base < 10000) {
    const heroId = Math.floor((base - 1000) / 10);
    const skinIndex = (base - 1000) % 10;
    return { skinId: n, heroId: heroId > 0 ? heroId : null, skinIndex, isPainted };
  }
  if (base >= 100000 && base < 200000) {
    const heroId = Math.floor((base - 100000) / 100);
    const skinIndex = (base - 100000) % 100;
    return { skinId: n, heroId: heroId > 0 ? heroId : null, skinIndex, isPainted };
  }
  return { skinId: n, heroId: null, skinIndex: null, isPainted };
}

export interface FeaturedSkin extends SkinMeta {
  slot: number;
}

export interface SkinDetail extends SkinMeta {
  acquired: number;
  acquiredAt: string | null;
}

export interface HeroMastery {
  heroId: number;
  level: number;
  name?: string;
  icon?: string | null;
  smallmap?: string | null;
}

export interface RecentHeroItem {
  heroId: number;
  name?: string;
  icon?: string | null;
  smallmap?: string | null;
}

export interface AchievementBreakdown {
  total: number;
  categories: {
    id: number;
    points: number;
    rank: number;
    updatedAt: string | null;
  }[];
}

function decodeCollection(node: SdpNode | null) {
  if (!node || node.type !== SdpType.Struct) return null;
  const fields = node.fields ?? [];
  const level = sdpInt(fields, 0);
  const qualities: Record<string, number> = {};
  for (const [k, v] of sdpTag(fields, 4)?.entries ?? []) {
    const name = COLLECTION_QUALITY[sdpInt([k], 0)];
    if (name) qualities[name] = sdpInt([v], 0);
  }
  const featuredSkins: FeaturedSkin[] = [];
  for (const [k, v] of sdpTag(fields, 5)?.entries ?? []) {
    const slot = sdpInt([k], 0);
    const skinId = sdpInt(v.fields, 0);
    if (skinId > 0) featuredSkins.push({ slot, ...decodeSkinId(skinId) });
  }
  featuredSkins.sort((a, b) => a.slot - b.slot);

  const battleEffects: Record<string, number> = {};
  let battleEffectsTotal = 0;
  for (const [k, v] of sdpTag(fields, 6)?.entries ?? []) {
    const q = sdpInt([k], 0);
    const count = sdpInt([v], 0);
    if (q === 0) battleEffectsTotal = count;
    else battleEffects[COLLECTION_QUALITY[q] ?? `tier_${q}`] = count;
  }

  const categories: Record<string, Record<string, number>> = {};
  for (const [k, v] of sdpTag(fields, 11)?.entries ?? []) {
    const catId = sdpInt([k], 0);
    const catMap = sdpTag(v.fields, 0)?.entries ?? [];
    const perQuality: Record<string, number> = {};
    for (const [qk, qv] of catMap) {
      const qId = sdpInt([qk], 0);
      const count = sdpInt(qv.fields, 0);
      perQuality[COLLECTION_QUALITY[qId] ?? `tier_${qId}`] = count;
    }
    categories[`cat_${catId}`] = perQuality;
  }

  return {
    level,
    tier: collectorTierOf(level),
    points: sdpInt(fields, 1),
    nextLevelPoints: sdpInt(fields, 10),
    qualities,
    featuredSkins,
    battleEffects: { total: battleEffectsTotal, byQuality: battleEffects },
    categories,
    maxedQualities: sdpInt(fields, 8),
    season: sdpInt(fields, 9),
  };
}

function decodeAffinity(node: SdpNode | null) {
  return (node?.items ?? []).map((item) => {
    const f = fieldsOf(item);
    const facePath = sdpText(f, 4);
    const relationType = sdpInt(f, 6);
    return {
      roleId: sdpBig(f, 0),
      zoneId: sdpInt(f, 1),
      name: sdpText(f, 2),
      faceId: sdpInt(f, 3),
      facePath,
      avatarUrl: avatarUrlOf(facePath),
      relationType,
      relation: AFFINITY_RELATIONS[relationType] ?? `relation_${relationType}`,
      borderId: sdpInt(f, 7),
    };
  });
}

function decodeSquad(fields: SdpNode[]) {
  const name = sdpText(fields, 17);
  const shortName = sdpText(fields, 18);
  if (!name && !shortName) return null;
  return { name, shortName };
}

function decodeTitle(node: SdpNode | null) {
  if (!node || node.type !== SdpType.Struct) return null;
  const f = node.fields ?? [];
  const expires = sdpInt(f, 2);
  const meta = decodeStringList(sdpTag(f, 3));
  return {
    id: sdpInt(f, 0),
    type: sdpInt(f, 1),
    expiresAt: isoFromSeconds(expires),
    meta,
  };
}

function decodeSkinDetails(node: SdpNode | null): SkinDetail[] {
  return (node?.items ?? [])
    .map((item) => {
      const f = fieldsOf(item);
      const skinId = sdpInt(f, 0);
      const acquired = sdpInt(f, 4);
      return {
        ...decodeSkinId(skinId),
        acquired,
        acquiredAt: isoFromSeconds(acquired),
      };
    })
    .filter((s) => s.skinId > 0);
}

function decodeHeroMasteries(node: SdpNode | null): HeroMastery[] {
  return (node?.items ?? [])
    .map((item) => {
      const f = fieldsOf(item);
      return { heroId: sdpInt(f, 0), level: sdpInt(f, 1) };
    })
    .filter((m) => m.heroId > 0);
}

function decodeAchievementBreakdown(node: SdpNode | null): AchievementBreakdown | null {
  if (!node || node.type !== SdpType.Struct) return null;
  const f = node.fields ?? [];
  const total = sdpInt(f, 0);
  const sub = fieldsOf(sdpTag(f, 1));
  const categories = (sdpTag(sub, 0)?.items ?? [])
    .map((item) => {
      const cf = fieldsOf(item);
      return {
        id: sdpInt(cf, 0),
        points: sdpInt(cf, 1),
        rank: sdpInt(cf, 2),
        updatedAt: isoFromSeconds(sdpInt(cf, 3)),
      };
    })
    .filter((c) => c.id > 0);
  if (!total && !categories.length) return null;
  return { total, categories };
}

function avatarUrlOf(facePath: string | null): string | null {
  return facePath ? `${AVATAR_CDN}/${facePath.replace(/^\/+/, "")}` : null;
}

function decodeVisitors(node: SdpNode | null) {
  return (node?.items ?? []).map((item) => {
    const f = fieldsOf(item);
    const facePath = sdpText(f, 2);
    return {
      roleId: sdpBig(f, 0),
      zoneId: sdpInt(f, 1),
      facePath,
      avatarUrl: avatarUrlOf(facePath),
      level: sdpInt(f, 3),
      faceId: sdpInt(f, 4),
    };
  });
}

export interface FavoriteHero {
  heroId: number;
  skinId: number;
  heroName?: string;
  icon?: string | null;
  smallmap?: string | null;
  portrait?: string | null;
  skinName?: string | null;
  skinSeries?: string | null;
  skinImage?: string | null;
}

export interface PlayerProfile {
  roleId: number;
  zoneId: number;
  name: string | null;
  level: number;
  faceId: number;
  nationality: number;
  rankLevel: number;
  rank: Rank | null;
  highestRankPoints: number;
  lastLogin: number;
  lastLoginAt: string | null;
  facePath: string | null;
  avatarUrl: string | null;
  signature: string | null;
  creditScore: number;
  charisma: number;
  gender: number;
  status: number;
  certified: boolean;
  achievementScore: number;
  achievementBreakdown: AchievementBreakdown | null;
  totalMatches: number;
  battleLikes: number;
  following: number;
  followers: number;
  likes: number;
  heroCount: number;
  skinCount: number;
  countryCode: string | null;
  location: string[];
  region: string[];
  squad: ReturnType<typeof decodeSquad>;
  title: ReturnType<typeof decodeTitle>;
  favoriteHero: FavoriteHero | null;
  heroMasteries: HeroMastery[];
  recentHeroes: number[];
  recentHeroItems: RecentHeroItem[];
  featuredProfileSkins: SkinMeta[];
  skins: number[];
  skinDetails: SkinDetail[];
  firstSkinAt: string | null;
  collection: ReturnType<typeof decodeCollection>;
  visitors: ReturnType<typeof decodeVisitors>;
  affinity: ReturnType<typeof decodeAffinity>;
}

function decodeStringList(node: SdpNode | null): string[] {
  return (node?.items ?? []).map((item) =>
    item.type === SdpType.String
      ? (item.raw ?? Buffer.alloc(0)).toString("utf8")
      : String(sdpPlain(item)),
  );
}

function decodeFavoriteHero(node: SdpNode | null): FavoriteHero | null {
  if (!node || node.type !== SdpType.Struct) return null;
  const f = node.fields ?? [];
  const heroId = sdpInt(f, 0);
  if (!heroId) return null;
  return { heroId, skinId: sdpInt(f, 1) };
}

function decodePlayerBase(fields: SdpNode[]): Omit<PlayerProfile, never> {
  const rankLevel = sdpInt(fields, 6);
  const facePath = sdpText(fields, 14);
  const location = decodeStringList(sdpTag(fields, 74));
  const region = decodeStringList(sdpTag(fields, 135));
  const skinDetails = decodeSkinDetails(sdpTag(fields, 92));
  const earliestSkin = skinDetails
    .map((s) => s.acquired)
    .filter((t) => t > 0)
    .sort((a, b) => a - b)[0];
  const recentHeroes = (sdpTag(fields, 143)?.items ?? [])
    .map((item) => (item.type === SdpType.Int ? Number(item.v) : 0))
    .filter((id) => id > 0);
  const featuredProfileSkins = (sdpTag(fields, 29)?.items ?? [])
    .map((item) => (item.type === SdpType.Int ? Number(item.v) : 0))
    .filter((id) => id > 0)
    .map((id) => decodeSkinId(id));
  const achievementBreakdown = decodeAchievementBreakdown(sdpTag(fields, 129));
  return {
    roleId: sdpInt(fields, 0),
    zoneId: sdpInt(fields, 1),
    name: sdpText(fields, 2),
    level: sdpInt(fields, 3),
    faceId: sdpInt(fields, 4),
    nationality: sdpInt(fields, 5),
    rankLevel,
    rank: rankOf(rankLevel),
    highestRankPoints: sdpInt(fields, 148),
    lastLogin: sdpInt(fields, 21),
    lastLoginAt: isoFromSeconds(sdpInt(fields, 21)),
    facePath,
    avatarUrl: avatarUrlOf(facePath),
    signature: sdpText(fields, 19),
    creditScore: sdpInt(fields, 20),
    charisma: sdpInt(fields, 23),
    gender: sdpInt(fields, 13),
    status: sdpInt(fields, 15),
    certified: sdpInt(fields, 16) === 1,
    achievementScore: sdpInt(fields, 8) || achievementBreakdown?.total || 0,
    achievementBreakdown,
    totalMatches: sdpInt(fields, 22),
    battleLikes: sdpInt(fields, 24),
    following: sdpInt(fields, 25),
    followers: sdpInt(fields, 149),
    likes: sdpInt(fields, 77),
    heroCount: sdpInt(fields, 9),
    skinCount: sdpInt(fields, 10),
    countryCode: sdpText(fields, 136),
    location: location.length ? location : region,
    region,
    squad: decodeSquad(fields),
    title: decodeTitle(sdpTag(fields, 40)),
    favoriteHero: decodeFavoriteHero(sdpTag(fields, 95)),
    heroMasteries: decodeHeroMasteries(sdpTag(fields, 94)),
    recentHeroes,
    recentHeroItems: recentHeroes.map((heroId) => ({ heroId })),
    featuredProfileSkins,
    skins: skinDetails.map((s) => s.skinId),
    skinDetails,
    firstSkinAt: earliestSkin ? isoFromSeconds(earliestSkin) : null,
    collection: decodeCollection(sdpTag(fields, 118)),
    visitors: decodeVisitors(sdpTag(fields, 27)),
    affinity: decodeAffinity(sdpTag(fields, 82)),
  };
}

export interface HeroStat {
  heroId: number;
  name?: string;
  icon?: string | null;
  smallmap?: string | null;
  portrait?: string | null;
  skinName?: string | null;
  skinSeries?: string | null;
  skinImage?: string | null;
  roles?: string[];
  lanes?: string[];
  matches: number;
  wins: number;
  winRate: number;
  skinId: number;
}

function decodeHeroDatas(items: SdpNode[] | undefined): HeroStat[] {
  return (items ?? []).map((item) => {
    const f = fieldsOf(item);
    const matches = sdpInt(f, 1);
    const wins = sdpInt(f, 2);
    return {
      heroId: sdpInt(f, 0),
      matches,
      wins,
      winRate: matches > 0 ? Number(((wins / matches) * 100).toFixed(2)) : 0,
      skinId: sdpInt(f, 3),
    };
  });
}

export interface BattleRecord {
  battleId: string;
  duration: number;
  time: number;
  timeAt: string | null;
  winCamp: number;
  pvpType: number;
  valid: boolean;
  detail: {
    camp: number;
    position: number;
    heroId: number;
    heroName?: string;
    heroIcon?: string | null;
    heroSmallmap?: string | null;
    heroPortrait?: string | null;
    equipment: number[];
    kills: number;
    deaths: number;
    assists: number;
    money: number;
    heroDamage: number;
    towerDamage: number;
  };
}

function decodeBattleRecords(items: SdpNode[] | undefined): BattleRecord[] {
  return (items ?? []).map((item) => {
    const f = fieldsOf(item);
    const d = fieldsOf(sdpTag(f, 7));
    const time = sdpInt(f, 2);
    return {
      battleId: sdpBig(f, 0),
      duration: sdpInt(f, 1),
      time,
      timeAt: isoFromSeconds(time),
      winCamp: sdpInt(f, 3),
      pvpType: sdpInt(f, 4),
      valid: sdpInt(f, 6) === 1,
      detail: {
        camp: sdpInt(d, 1),
        position: sdpInt(d, 2),
        heroId: sdpInt(d, 3),
        equipment: (sdpTag(d, 4)?.items ?? []).map((e) => sdpInt(fieldsOf(e), 0)),
        kills: sdpInt(d, 5),
        deaths: sdpInt(d, 6),
        assists: sdpInt(d, 7),
        money: sdpInt(d, 8),
        heroDamage: sdpInt(d, 12),
        towerDamage: sdpInt(d, 13),
      },
    };
  });
}

const PVP_MODE_NAMES: Record<number, string> = {
  1: "classic",
  2: "ranked",
  4: "brawl",
  9: "custom",
  12: "arcade",
  17: "vs_ai",
  21: "survival",
  39: "chess",
  47: "magic_chess",
  88: "mcl",
  89: "tournament",
  164: "rising",
};

function decodeStatsByType(node: SdpNode | null) {
  const out: Record<string, unknown> = {};
  for (const [k, v] of node?.entries ?? []) {
    const typeId = sdpInt([k], 0);
    const f = v.fields ?? [];
    const matches = sdpInt(f, 0);
    const wins = sdpInt(f, 1);
    out[PVP_MODE_NAMES[typeId] ?? `mode_${typeId}`] = {
      typeId,
      matches,
      wins,
      losses: Math.max(0, matches - wins),
      winRate: matches > 0 ? Number(((wins / matches) * 100).toFixed(2)) : 0,
      mvp: sdpInt(f, 2),
      avg: {
        kda: sdpInt(f, 8) / 100,
        join: sdpInt(f, 9) / 100,
        money: sdpInt(f, 10),
        damage: sdpInt(f, 11),
        taken: sdpInt(f, 12),
        tower: sdpInt(f, 13),
      },
      heroes: decodeHeroDatas(sdpTag(f, 66)?.items),
    };
  }
  return out;
}

export interface HeroMatchCount {
  heroId: number;
  name?: string;
  icon?: string | null;
  smallmap?: string | null;
  portrait?: string | null;
  matches: number;
}

export interface PlayerStats {
  roleId: number;
  zoneId: number;
  name: string | null;
  totalMatches: number;
  wins: number;
  losses: number;
  winRate: number;
  mvp: number;
  loseMvp: number;
  highestRankLevel: number;
  highestRank: Rank | null;
  lastActive: number;
  lastActiveAt: string | null;
  signatureHero: HeroStat | null;
  showcaseHeroes: HeroMatchCount[];
  kills: { double: number; triple: number; quadra: number; penta: number; overFive: number };
  avg: { kda: number; join: number; money: number; damage: number; taken: number; tower: number };
  profile: PlayerProfile;
  heroes: HeroStat[];
  topHeroes: HeroStat[];
  heroMatchCounts: HeroMatchCount[];
  matches: BattleRecord[];
  byMode: Record<string, unknown>;
}

function decodeHeroMatchCounts(node: SdpNode | null): HeroMatchCount[] {
  const list: HeroMatchCount[] = [];
  for (const [k, v] of node?.entries ?? []) {
    const heroId = sdpInt([k], 0);
    const matches = sdpInt([v], 0);
    if (heroId > 0 && matches > 0) list.push({ heroId, matches });
  }
  return list.sort((a, b) => b.matches - a.matches);
}

function decodeSignatureHero(node: SdpNode | null): HeroStat | null {
  if (!node || node.type !== SdpType.Struct) return null;
  const f = node.fields ?? [];
  const heroId = sdpInt(f, 0);
  if (!heroId) return null;
  const matches = sdpInt(f, 1);
  const wins = sdpInt(f, 2);
  return {
    heroId,
    matches,
    wins,
    winRate: matches > 0 ? Number(((wins / matches) * 100).toFixed(2)) : 0,
    skinId: sdpInt(f, 3),
  };
}

function decodeGameStats(body: Buffer, roleId: number, zoneId: number): PlayerStats {
  const root = fieldsOf(sdpTag(decodeSdp(body), 0));
  const profileFields = fieldsOf(sdpTag(root, 19));
  const summaryFields = fieldsOf(sdpTag(root, 33));
  const totalMatches = sdpInt(root, 0);
  const wins = sdpInt(root, 1);
  const heroes = decodeHeroDatas(sdpTag(root, 30)?.items);
  const highestRankLevel =
    sdpInt(summaryFields, 3) || sdpInt(summaryFields, 2) || sdpInt(root, 24);
  const lastActive = sdpInt(summaryFields, 12);
  const showcaseHeroes: HeroMatchCount[] = (sdpTag(summaryFields, 29)?.items ?? [])
    .map((item) => ({ heroId: item.type === SdpType.Int ? Number(item.v) : 0, matches: 0 }))
    .filter((h) => h.heroId > 0);
  return {
    roleId: sdpInt(root, 17) || roleId,
    zoneId: sdpInt(root, 18) || zoneId,
    name: sdpText(profileFields, 2),
    totalMatches,
    wins,
    losses: Math.max(0, totalMatches - wins),
    winRate: totalMatches > 0 ? Number(((wins / totalMatches) * 100).toFixed(2)) : 0,
    mvp: sdpInt(root, 5),
    loseMvp: sdpInt(root, 23),
    highestRankLevel,
    highestRank: rankOf(highestRankLevel),
    lastActive,
    lastActiveAt: isoFromSeconds(lastActive),
    signatureHero: decodeSignatureHero(sdpTag(summaryFields, 13)),
    showcaseHeroes,
    kills: {
      double: sdpInt(root, 6),
      triple: sdpInt(root, 7),
      quadra: sdpInt(root, 8),
      penta: sdpInt(root, 9),
      overFive: sdpInt(root, 10),
    },
    avg: {
      kda: sdpInt(root, 11) / 100,
      join: sdpInt(root, 12) / 100,
      money: sdpInt(root, 13),
      damage: sdpInt(root, 14),
      taken: sdpInt(root, 15),
      tower: sdpInt(root, 16),
    },
    profile: decodePlayerBase(profileFields),
    heroes,
    topHeroes: [...heroes].sort((a, b) => b.matches - a.matches).slice(0, 10),
    heroMatchCounts: decodeHeroMatchCounts(sdpTag(root, 52)),
    matches: decodeBattleRecords(sdpTag(root, 31)?.items),
    byMode: decodeStatsByType(sdpTag(root, 32)),
  };
}

const GMS_BASE = "https://api.gms.moontontech.com";
const GMS_APP_ID = 2669606;
const GMS_ACT_ID = 2669607;
const GMS_HERO_SOURCE = 2756564;
const GMS_HERO_OBJECT = 2667538;

export interface HeroAsset {
  heroId: number;
  name: string;
  icon: string | null;
  smallmap: string | null;
  portrait: string | null;
  roles: string[];
  lanes: string[];
}

function nonEmptyStrings(list: unknown): string[] {
  return Array.isArray(list)
    ? list.map((x) => String(x ?? "").trim()).filter(Boolean)
    : [];
}

export async function fetchHeroAssets(lang = "id"): Promise<Map<number, HeroAsset>> {
  const headers: Record<string, string> = {
    "User-Agent": "Mozilla/5.0",
    "X-AppId": String(GMS_APP_ID),
    "X-ActId": String(GMS_ACT_ID),
    "X-Lang": encodeURIComponent(lang),
    Origin: "https://www.mobilelegends.com",
    Referer: "https://www.mobilelegends.com/",
  };
  const baseRes = await fetch(`${GMS_BASE}/api/act/basev4`, {
    headers,
    signal: AbortSignal.timeout(15000),
  });
  if (!baseRes.ok) throw new MlbbError(`GMS basev4 HTTP ${baseRes.status}`, { status: baseRes.status });
  const baseJson: any = await baseRes.json();
  const enigma = baseJson?.data?.server?.enigma;
  if (!enigma) throw new MlbbError("GMS basev4 missing enigma key");

  const apiPath = `/api/gms/source/${GMS_APP_ID}/${GMS_HERO_SOURCE}`;
  const body = JSON.stringify({
    pageSize: 200,
    pageIndex: 1,
    filters: [],
    sorts: [{ data: { field: "hero_id", order: "asc" }, type: "sequence" }],
    fields: [
      "hero_id",
      "head_big",
      "hero.data.name",
      "hero.data.head",
      "hero.data.smallmap",
      "hero.data.sortlabel",
      "hero.data.roadsortlabel",
    ],
    object: [GMS_HERO_OBJECT],
  });
  const authorization = createHmac("sha1", enigma)
    .update(["POST", apiPath, "", body].join("\n"))
    .digest("base64");
  const res = await fetch(`${GMS_BASE}${apiPath}`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json;charset=UTF-8", Authorization: authorization },
    body,
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new MlbbError(`GMS hero list HTTP ${res.status}`, { status: res.status });
  const json: any = await res.json();
  const map = new Map<number, HeroAsset>();
  for (const record of json?.data?.records ?? []) {
    const data = record?.data;
    const heroId = Number(data?.hero_id);
    const h = data?.hero?.data;
    const name = h?.name;
    if (!heroId || !name) continue;
    const icon = typeof h?.head === "string" && h.head ? h.head : null;
    const smallmap = typeof h?.smallmap === "string" && h.smallmap ? h.smallmap : null;
    const portrait = typeof data?.head_big === "string" && data.head_big ? data.head_big : null;
    map.set(heroId, {
      heroId,
      name: String(name),
      icon,
      smallmap,
      portrait,
      roles: nonEmptyStrings(h?.sortlabel),
      lanes: nonEmptyStrings(h?.roadsortlabel),
    });
  }
  return map;
}

export async function fetchHeroMap(lang = "id"): Promise<Map<number, string>> {
  const assets = await fetchHeroAssets(lang);
  const map = new Map<number, string>();
  for (const [id, asset] of assets) map.set(id, asset.name);
  return map;
}

const SKIN_CATALOG_URL = "https://mlbbdex.com/en/skins/calendar/skins.json";
const SKIN_IMG_BASE = "https://mlbbdex.com/visuels/heros";
const FANDOM_API = "https://mobile-legends.fandom.com/api.php";

export function fandomSkinFileTitle(skinId: number): string | null {
  const n = Number(skinId);
  if (!Number.isSafeInteger(n) || n <= 0) return null;
  const s = String(n);
  if (s.startsWith("6") && (s.length === 6 || s.length === 8)) {
    const color = s.slice(-1).padStart(2, "0");
    const base = Number(s.slice(1, -1));
    if (!Number.isSafeInteger(base) || base <= 0) return null;
    const wikiId = base < 10000 ? String(base - 1000).padStart(3, "0") : String(base);
    return `File:Hero${wikiId}-color${color}-portrait.png`;
  }
  if (n >= 1000 && n < 10000) {
    return `File:Hero${String(n - 1000).padStart(3, "0")}-portrait.png`;
  }
  if (n >= 100000) {
    return `File:Hero${n}-portrait.png`;
  }
  return null;
}

const fandomPortraitCache = new Map<number, string | null>();

export async function resolveFandomSkinPortraits(skinIds: number[]): Promise<Map<number, string>> {
  const unique = [...new Set(skinIds.filter((id) => Number.isSafeInteger(id) && id > 0))];
  const toFetch: { skinId: number; title: string }[] = [];
  for (const skinId of unique) {
    if (fandomPortraitCache.has(skinId)) continue;
    const title = fandomSkinFileTitle(skinId);
    if (title) toFetch.push({ skinId, title });
    else fandomPortraitCache.set(skinId, null);
  }

  for (let i = 0; i < toFetch.length; i += 50) {
    const batch = toFetch.slice(i, i + 50);
    const titleToIds = new Map<string, number[]>();
    for (const item of batch) {
      const list = titleToIds.get(item.title) ?? [];
      list.push(item.skinId);
      titleToIds.set(item.title, list);
    }
    const url =
      `${FANDOM_API}?action=query&titles=${encodeURIComponent(batch.map((b) => b.title).join("|"))}` +
      `&prop=imageinfo&iiprop=url&format=json`;
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": "ml-stalk/1.0" },
        signal: AbortSignal.timeout(12000),
      });
      if (!res.ok) continue;
      const json: any = await res.json();
      const pages = Object.values(json?.query?.pages ?? {}) as any[];
      const resolvedTitles = new Set<string>();
      for (const page of pages) {
        const title = String(page?.title ?? "");
        const imgUrl = typeof page?.imageinfo?.[0]?.url === "string" ? page.imageinfo[0].url : null;
        const ids = titleToIds.get(title) ?? [];
        resolvedTitles.add(title);
        for (const id of ids) fandomPortraitCache.set(id, imgUrl);
      }
      for (const item of batch) {
        if (!resolvedTitles.has(item.title) && !fandomPortraitCache.has(item.skinId)) {
          fandomPortraitCache.set(item.skinId, null);
        }
      }
    } catch {}
  }

  const out = new Map<number, string>();
  for (const skinId of unique) {
    const hit = fandomPortraitCache.get(skinId);
    if (hit) out.set(skinId, hit);
  }
  return out;
}

export function collectUnresolvedSkinIds(result: StalkResult): number[] {
  const ids: number[] = [];
  const check = (sk: SkinMeta) => {
    if (!sk.skinImage || sk.isPainted) ids.push(sk.skinId);
  };
  if (result.profile.favoriteHero?.skinId && !result.profile.favoriteHero.skinImage) {
    ids.push(result.profile.favoriteHero.skinId);
  }
  for (const sk of result.profile.featuredProfileSkins) check(sk);
  for (const sk of result.profile.skinDetails) check(sk);
  for (const sk of result.profile.collection?.featuredSkins ?? []) check(sk);
  if (result.stats.signatureHero?.skinId && !result.stats.signatureHero.skinImage) {
    ids.push(result.stats.signatureHero.skinId);
  }
  for (const h of result.stats.heroes) {
    if (h.skinId && !h.skinImage) ids.push(h.skinId);
  }
  return [...new Set(ids)];
}

export function applyFandomSkinPortraits(result: StalkResult, portraits: Map<number, string>): void {
  const patchSkin = (sk: SkinMeta) => {
    const url = portraits.get(sk.skinId);
    if (!url) return;
    if (!sk.skinImage || sk.isPainted) sk.skinImage = url;
  };
  if (result.profile.favoriteHero?.skinId && !result.profile.favoriteHero.skinImage) {
    const url = portraits.get(result.profile.favoriteHero.skinId);
    if (url) result.profile.favoriteHero.skinImage = url;
  }
  for (const sk of result.profile.featuredProfileSkins) patchSkin(sk);
  for (const sk of result.profile.skinDetails) patchSkin(sk);
  for (const sk of result.profile.collection?.featuredSkins ?? []) patchSkin(sk);
  if (result.stats.signatureHero?.skinId && !result.stats.signatureHero.skinImage) {
    const url = portraits.get(result.stats.signatureHero.skinId);
    if (url) result.stats.signatureHero.skinImage = url;
  }
  for (const h of result.stats.heroes) {
    if (h.skinId && !h.skinImage) {
      const url = portraits.get(h.skinId);
      if (url) h.skinImage = url;
    }
  }
}

export interface SkinAsset {
  skinId: number;
  heroName: string;
  name: string;
  series: string | null;
  release: string | null;
  image: string | null;
}

export async function fetchSkinAssets(): Promise<Map<number, SkinAsset>> {
  const res = await fetch(SKIN_CATALOG_URL, {
    headers: { "User-Agent": "Mozilla/5.0" },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new MlbbError(`MLBBDex skin catalog HTTP ${res.status}`, { status: res.status });
  const json: any = await res.json();
  const heroes: [string, string][] = Array.isArray(json?.heros) ? json.heros : [];
  const seriesList: string[] = Array.isArray(json?.series) ? json.series : [];
  const map = new Map<number, SkinAsset>();

  for (const row of json?.skins ?? []) {
    if (!Array.isArray(row)) continue;
    const [hIdx, rawId, name, _rarity, sIdx, release, _avail, _price, _obtain, imgPath] = row;
    const hero = heroes[hIdx];
    if (!hero || !rawId || !name) continue;
    const rawStr = String(rawId).trim();
    if (!/^\d+$/.test(rawStr)) continue;
    const rawNum = Number(rawStr);
    const inGameId = rawStr.length <= 4 ? 1000 + rawNum : rawNum;
    const [slug, heroName] = hero;
    const series = typeof sIdx === "number" && sIdx >= 0 ? seriesList[sIdx] ?? null : null;
    const image =
      typeof imgPath === "string" && imgPath
        ? `${SKIN_IMG_BASE}/${slug}/${imgPath.replace(/^\/+/, "")}`
        : null;
    map.set(inGameId, {
      skinId: inGameId,
      heroName: String(heroName),
      name: String(name),
      series,
      release: typeof release === "string" && release ? release : null,
      image,
    });
  }
  return map;
}

function lookupSkinAsset(
  skinAssets: Map<number, SkinAsset>,
  skinId: number,
): SkinAsset | undefined {
  const direct = skinAssets.get(skinId);
  if (direct) return direct;
  const s = String(skinId);
  if (s.startsWith("6") && (s.length === 6 || s.length === 8)) {
    const base = Number(s.slice(1, -1));
    return skinAssets.get(base);
  }
  return undefined;
}

export function applySkinAssets(result: StalkResult, skinAssets: Map<number, SkinAsset>): void {
  const patchSkin = (sk: SkinMeta) => {
    const a = lookupSkinAsset(skinAssets, sk.skinId);
    if (!a) return;
    sk.skinName = sk.isPainted ? `${a.name} (Painted)` : a.name;
    sk.skinSeries = a.series;
    sk.skinImage = a.image;
    sk.skinRelease = a.release;
    if (!sk.heroName) sk.heroName = a.heroName;
  };
  const patchFav = (fav: FavoriteHero | null) => {
    if (!fav || !fav.skinId) return;
    const a = lookupSkinAsset(skinAssets, fav.skinId);
    if (!a) return;
    fav.skinName = a.name;
    fav.skinSeries = a.series;
    fav.skinImage = a.image;
  };
  const patchHeroStat = (hero: HeroStat) => {
    if (!hero.skinId) return;
    const a = lookupSkinAsset(skinAssets, hero.skinId);
    if (!a) return;
    hero.skinName = a.name;
    hero.skinSeries = a.series;
    hero.skinImage = a.image;
  };

  patchFav(result.profile.favoriteHero);
  patchFav(result.stats.profile.favoriteHero);
  for (const sk of result.profile.featuredProfileSkins) patchSkin(sk);
  for (const sk of result.profile.skinDetails) patchSkin(sk);
  for (const sk of result.profile.collection?.featuredSkins ?? []) patchSkin(sk);
  if (result.stats.signatureHero) patchHeroStat(result.stats.signatureHero);
  for (const hero of result.stats.heroes) patchHeroStat(hero);
  for (const hero of result.stats.topHeroes) patchHeroStat(hero);
}

export interface GuestLoginOptions {
  timeout?: number;
  roleDelay?: number;
  authHost?: string;
  authPort?: number;
  authBundle?: AuthBundle;
  authFile?: string;
  authPcap?: string;
  forceGuest?: boolean;
}

export interface SearchPlayerResult {
  roleId: number;
  zoneId: number;
  name: string | null;
  level: number;
  faceId: number;
  facePath: string | null;
  avatarUrl: string | null;
  rankLevel: number;
  rank: Rank | null;
  charisma: number;
  skinCount: number;
  lastLogin: number;
  lastLoginAt: string | null;
  clientVersion: string | null;
  countryCode: string | null;
}

export interface PlayerPresence extends SearchPlayerResult {}

export interface AlbumPhoto {
  slot: number;
  photoId: string;
  path: string;
  url: string;
  uploadedAt: string | null;
}

export interface PlayerAlbum {
  popularity: number;
  likes: number;
  photos: AlbumPhoto[];
  gifts: { giftId: number; count: number }[];
  totalGifts: number;
}

export interface CareerRecordBlock {
  matches: number;
  wins: number;
  losses: number;
  winRate: number;
  mvp: number;
  doubleKills: number;
  tripleKills: number;
  maniac: number;
  savage: number;
  legendary: number;
  avgKda: number;
  avgJoin: number;
  avgGoldPerMin: number;
  avgDamagePerMin: number;
  avgTakenPerMin: number;
  avgTowerDamage: number;
  maxKills: number;
  maxAssists: number;
  maxWinStreak: number;
  maxDamagePerMin: number;
  maxTakenPerMin: number;
  maxGoldPerMin: number;
  firstBlood: number;
}

export interface CareerRecords {
  allTime: CareerRecordBlock | null;
  classic: CareerRecordBlock | null;
  ranked: CareerRecordBlock | null;
}

function decodePlayerCard(f: SdpNode[]): SearchPlayerResult {
  const rankLevel = sdpInt(f, 8);
  const facePath = sdpText(f, 16);
  const lastLogin = sdpInt(f, 5);
  return {
    roleId: sdpInt(f, 0),
    zoneId: sdpInt(f, 1),
    name: sdpText(f, 2),
    level: sdpInt(f, 3),
    faceId: sdpInt(f, 4),
    facePath,
    avatarUrl: avatarUrlOf(facePath),
    rankLevel,
    rank: rankOf(rankLevel),
    charisma: sdpInt(f, 7),
    skinCount: sdpInt(f, 83),
    lastLogin,
    lastLoginAt: isoFromSeconds(lastLogin),
    clientVersion: sdpText(f, 13),
    countryCode: sdpText(f, 87) || sdpText(f, 97),
  };
}

function decodeAlbum(body: Buffer): PlayerAlbum {
  const root = fieldsOf(sdpTag(decodeSdp(body), 0));
  const photos: AlbumPhoto[] = [];
  for (const [k, v] of sdpTag(root, 10)?.entries ?? []) {
    const slot = sdpInt([k], 0);
    const outer = fieldsOf(sdpTag(v.fields, 0));
    const meta = fieldsOf(sdpTag(outer, 0));
    const paths = decodeStringList(sdpTag(fieldsOf(sdpTag(outer, 1)), 0));
    const photoId = sdpBig(meta, 0);
    const uploadedAt = isoFromSeconds(sdpInt(meta, 5));
    for (const p of paths) {
      const url = avatarUrlOf(p);
      if (url) photos.push({ slot, photoId, path: p, url, uploadedAt });
    }
  }
  photos.sort((a, b) => a.slot - b.slot);

  const gifts: { giftId: number; count: number }[] = [];
  let totalGifts = 0;
  for (const [k, v] of sdpTag(root, 11)?.entries ?? []) {
    const giftId = sdpInt([k], 0);
    const count = sdpInt([v], 0);
    if (giftId > 0 && count > 0) {
      gifts.push({ giftId, count });
      totalGifts += count;
    }
  }
  gifts.sort((a, b) => b.count - a.count);

  return {
    popularity: sdpInt(root, 1),
    likes: sdpInt(root, 2),
    photos,
    gifts,
    totalGifts,
  };
}

function decodeCareerBlock(f: SdpNode[]): CareerRecordBlock {
  const matches = sdpInt(f, 0);
  const wins = sdpInt(f, 1);
  return {
    matches,
    wins,
    losses: Math.max(0, matches - wins),
    winRate: matches > 0 ? Number(((wins / matches) * 100).toFixed(2)) : 0,
    mvp: sdpInt(f, 2),
    doubleKills: sdpInt(f, 3),
    tripleKills: sdpInt(f, 4),
    maniac: sdpInt(f, 5),
    savage: sdpInt(f, 6),
    legendary: sdpInt(f, 7),
    avgKda: sdpInt(f, 8) / 100,
    avgJoin: sdpInt(f, 9) / 100,
    avgGoldPerMin: sdpInt(f, 10),
    avgDamagePerMin: sdpInt(f, 11),
    avgTakenPerMin: sdpInt(f, 12),
    avgTowerDamage: sdpInt(f, 13),
    maxKills: sdpInt(f, 20),
    maxAssists: sdpInt(f, 21),
    maxWinStreak: sdpInt(f, 22),
    maxDamagePerMin: sdpInt(f, 23),
    maxTakenPerMin: sdpInt(f, 24),
    maxGoldPerMin: sdpInt(f, 25),
    firstBlood: sdpInt(f, 26),
  };
}

function decodeCareerRecords(body: Buffer): CareerRecords {
  const root = fieldsOf(sdpTag(decodeSdp(body), 0));
  let allTime: CareerRecordBlock | null = null;
  let classic: CareerRecordBlock | null = null;
  let ranked: CareerRecordBlock | null = null;
  for (const [k, v] of sdpTag(root, 0)?.entries ?? []) {
    const key = k.type === SdpType.String ? (k.raw ?? Buffer.alloc(0)).toString("utf8") : "";
    const block = decodeCareerBlock(v.fields ?? []);
    if (key === "0:0") allTime = block;
    else if (key === "0:1") classic = block;
    else if (key === "0:2") ranked = block;
  }
  return { allTime, classic, ranked };
}

function resolveAuthBundle(opts: GuestLoginOptions): AuthBundle | null {
  if (opts.forceGuest) return null;
  if (opts.authBundle) return opts.authBundle;
  const authFile = opts.authFile ?? process.env.MLBB_AUTH_FILE;
  if (authFile) return loadAuthBundleFile(authFile);
  const authPcap = opts.authPcap ?? process.env.MLBB_AUTH_PCAP;
  if (authPcap) return extractAuthFromPcap(authPcap);
  const defaultAuth = path.join(process.cwd(), ".mlbb-auth.json");
  if (fs.existsSync(defaultAuth)) return loadAuthBundleFile(defaultAuth);
  for (const pcap of listDefaultPcaps(process.cwd())) {
    try {
      return extractAuthFromPcap(pcap);
    } catch {}
  }
  return null;
}

async function gameAuth(
  id: GuestIdentity,
  bundle: AuthBundle | null,
  opts: GuestLoginOptions,
): Promise<AuthResult> {
  const timeout = opts.timeout ?? 12000;
  const host = opts.authHost ?? bundle?.authHost ?? AUTH_HOST;
  const port = opts.authPort ?? bundle?.authPort ?? AUTH_PORT;
  const link = new SocketLink(host, port, timeout, "auth");
  await link.open();
  try {
    const loginPayload = bundle
      ? Buffer.from(bundle.loginInnerB64, "base64")
      : buildLoginInner(id);
    if (process.env.MLBB_DEBUG) {
      console.error("login payload len", loginPayload.length, "mode", bundle ? "capture" : "guest");
    }
    link.writeRaw(authWrap(loginPayload));
    const authFrame = await link.expect(OP.AuthSc, timeout);
    const fields = fieldsOf(sdpTag(decodeSdp(authFrame.body), 0));
    const account = sdpInt(fields, 0);
    const sessionKey = sdpText(fields, 1);
    const ip = sdpText(fields, 7);
    const zoneStruct = sdpTag(fields, 2);
    const zoneId = zoneStruct ? sdpInt(zoneStruct.fields, 0) : 0;
    if (!account || !sessionKey) {
      if (process.env.MLBB_DEBUG) {
        const describe = (nodes: SdpNode[]): unknown =>
          nodes.map((n) => ({
            tag: n.tag,
            type: n.type,
            v: n.type === SdpType.String ? `<${n.raw?.length ?? 0} bytes>` : n.v?.toString(),
            fields: n.fields ? describe(n.fields) : undefined,
            items: n.items ? describe(n.items) : undefined,
          }));
        console.error("auth reply structure:", JSON.stringify(describe(decodeSdp(authFrame.body))));
      }
      const topLevel = decodeSdp(authFrame.body);
      const codeNode = sdpTag(topLevel, 5);
      const code =
        codeNode && (codeNode.type === SdpType.Int || codeNode.type === SdpType.Neg)
          ? ` (server error code ${codeNode.v})`
          : "";
      throw new MlbbError(`game auth did not return an account${code}`);
    }

    const partial = { account, sessionKey, ip, zoneId };
    const upgradeBody = bundle?.checkUpgradeBodyB64
      ? patchCheckUpgradeTemplate(bundle.checkUpgradeBodyB64, partial)
      : buildCheckUpgrade(id, partial);
    link.writeRaw(authWrap(innerFrame(OP.Upgrade, 1, upgradeBody)));
    const upgradeFrame = await link.expect(OP.UpgradeSc, timeout);
    const upgradeFields = fieldsOf(sdpTag(decodeSdp(upgradeFrame.body), 0));
    const address = sdpText(upgradeFields, 1);
    const serverVersion = sdpText(upgradeFields, 2);
    if (!address) throw new MlbbError("game auth did not return a zone address");
    const [zHost, portText] = address.trim().split(":");
    const zPort = Number(portText);
    return {
      ...partial,
      serverVersion,
      host: zHost || address.trim(),
      port: Number.isSafeInteger(zPort) && zPort > 0 ? zPort : 30103,
    };
  } finally {
    link.close();
  }
}

export class GameSession {
  private msgId = 0;
  private seq = 0;
  private timeout: number;

  constructor(
    private link: SocketLink,
    private auth: AuthResult,
    opts: GuestLoginOptions = {},
  ) {
    this.timeout = opts.timeout ?? 12000;
  }

  get serverInfo() {
    return { host: this.auth.host, port: this.auth.port, zoneId: this.auth.zoneId, serverVersion: this.auth.serverVersion };
  }

  async request(
    opcode: number,
    opcodeSc: number,
    body: Buffer,
    flag = 0,
    retries = 1,
  ): Promise<Frame> {
    let lastError: unknown = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        this.msgId += 1;
        this.seq = 1;
        const frame = zoneFrame(opcode, flag ? flag : 1, this.msgId, body, flag ? 1 : 0);
        if (process.env.MLBB_DEBUG) {
          console.error("send", opcode.toString(16), "msg", this.msgId, "len", body.length);
        }
        this.link.writeRaw(frame);
        const reply = await this.link.expect(opcodeSc, this.timeout);
        if (process.env.MLBB_DEBUG) {
          console.error("recv", opcodeSc.toString(16), reply.body.length);
        }
        return reply;
      } catch (err) {
        lastError = err;
        if (attempt < retries) await sleep(700);
      }
    }
    throw lastError;
  }

  async profile(roleId: number, zoneId: number): Promise<PlayerProfile> {
    const reply = await this.request(OP.Profile, OP.ProfileSc, buildProfileQuery(roleId, zoneId));
    const fields = fieldsOf(sdpTag(decodeSdp(reply.body), 0));
    return { ...decodePlayerBase(fields), roleId: sdpInt(fields, 0) || roleId, zoneId: sdpInt(fields, 1) || zoneId };
  }

  async stats(roleId: number, zoneId: number): Promise<PlayerStats> {
    const reply = await this.request(OP.Stats, OP.StatsSc, buildBattleData(roleId, zoneId), 1, 2);
    return decodeGameStats(reply.body, roleId, zoneId);
  }

  async history(roleId: number, zoneId: number): Promise<string[]> {
    const reply = await this.request(OP.History, OP.HistorySc, buildHistoryQuery(roleId, zoneId), 1, 1);
    const root = fieldsOf(sdpTag(decodeSdp(reply.body), 0));
    const listNode = sdpTag(root, 2);
    if (!listNode || listNode.type !== SdpType.List) return [];
    return (listNode.items ?? []).map((item) => sdpBig(fieldsOf(item), 0));
  }

  async search(query: string): Promise<SearchPlayerResult[]> {
    const q = query.trim();
    if (!q) return [];
    const reply = await this.request(OP.Search, OP.SearchSc, buildSearchQuery(q), 0, 1);
    const root = fieldsOf(sdpTag(decodeSdp(reply.body), 0));
    const listNode = sdpTag(root, 0);
    if (!listNode || listNode.type !== SdpType.List) return [];
    return (listNode.items ?? [])
      .map((item) => decodePlayerCard(fieldsOf(item)))
      .filter((r) => r.roleId > 0);
  }

  async presence(roleId: number, zoneId: number): Promise<PlayerPresence | null> {
    const reply = await this.request(OP.Presence, OP.PresenceSc, buildProfileQuery(roleId, zoneId), 0, 1);
    const root = fieldsOf(sdpTag(decodeSdp(reply.body), 0));
    const cardFields = fieldsOf(sdpTag(root, 0));
    if (!cardFields.length) return null;
    const card = decodePlayerCard(cardFields);
    return card.roleId ? card : null;
  }

  async album(roleId: number, zoneId: number): Promise<PlayerAlbum> {
    const reply = await this.request(OP.Album, OP.AlbumSc, buildAlbumQuery(roleId, zoneId), 2, 1);
    return decodeAlbum(reply.body);
  }

  async career(roleId: number, zoneId: number): Promise<CareerRecords> {
    const reply = await this.request(OP.Career, OP.CareerSc, buildProfileQuery(roleId, zoneId), 0, 1);
    return decodeCareerRecords(reply.body);
  }

  close(): void {
    this.link.close();
  }
}

export async function gameLogin(opts: GuestLoginOptions = {}): Promise<GameSession> {
  const id = newIdentity();
  const bundle = resolveAuthBundle(opts);
  const auth = await gameAuth(id, bundle, opts);
  const link = new SocketLink(auth.host, auth.port, opts.timeout ?? 12000, "game");
  await link.open();
  const session = new GameSession(link, auth, opts);
  try {
    const netConnectBody = bundle?.netConnectBodyB64
      ? patchNetConnectTemplate(bundle.netConnectBodyB64, auth)
      : buildNetConnect(id, auth);
    const roleInitBody = bundle?.roleInitBodyB64
      ? patchRoleInitTemplate(bundle.roleInitBodyB64, auth)
      : buildRoleInit(id, auth);
    await session.request(OP.Connect, OP.ConnectSc, netConnectBody);
    await sleep(opts.roleDelay ?? 350);
    await session.request(OP.Role, OP.RoleSc, roleInitBody, 0, 2);
    return session;
  } catch (err) {
    link.close();
    throw err;
  }
}

export const guestLogin = gameLogin;

export interface StalkResult {
  roleId: number;
  zoneId: number;
  profile: PlayerProfile;
  stats: PlayerStats;
  presence: PlayerPresence | null;
  album: PlayerAlbum | null;
  career: CareerRecords | null;
  history: string[];
  errors: Record<string, string>;
}

export async function searchPlayers(
  query: string,
  opts: GuestLoginOptions = {},
): Promise<SearchPlayerResult[]> {
  const session = await gameLogin(opts);
  try {
    return await session.search(query);
  } finally {
    session.close();
  }
}

export function applyHeroAssets(result: StalkResult, heroAssets: Map<number, HeroAsset>): void {
  const applyHeroStat = (hero: HeroStat) => {
    const a = heroAssets.get(hero.heroId);
    if (!a) return;
    hero.name = a.name;
    hero.icon = a.icon;
    hero.smallmap = a.smallmap;
    hero.portrait = a.portrait;
    hero.roles = a.roles;
    hero.lanes = a.lanes;
  };
  const applyFavorite = (fav: FavoriteHero | null) => {
    if (!fav) return;
    const a = heroAssets.get(fav.heroId);
    if (!a) return;
    fav.heroName = a.name;
    fav.icon = a.icon;
    fav.smallmap = a.smallmap;
    fav.portrait = a.portrait;
  };
  const applySkin = (sk: SkinMeta) => {
    if (!sk.heroId) return;
    const a = heroAssets.get(sk.heroId);
    if (!a) return;
    sk.heroName = a.name;
    sk.heroIcon = a.icon;
    sk.heroPortrait = a.portrait;
  };

  applyFavorite(result.profile.favoriteHero);
  applyFavorite(result.stats.profile.favoriteHero);
  for (const m of result.profile.heroMasteries) {
    const a = heroAssets.get(m.heroId);
    if (!a) continue;
    m.name = a.name;
    m.icon = a.icon;
    m.smallmap = a.smallmap;
  }
  for (const rh of result.profile.recentHeroItems) {
    const a = heroAssets.get(rh.heroId);
    if (!a) continue;
    rh.name = a.name;
    rh.icon = a.icon;
    rh.smallmap = a.smallmap;
  }
  for (const sk of result.profile.featuredProfileSkins) applySkin(sk);
  for (const sk of result.profile.skinDetails) applySkin(sk);
  for (const sk of result.profile.collection?.featuredSkins ?? []) applySkin(sk);

  if (result.stats.signatureHero) applyHeroStat(result.stats.signatureHero);
  for (const sh of result.stats.showcaseHeroes) {
    const a = heroAssets.get(sh.heroId);
    if (!a) continue;
    sh.name = a.name;
    sh.icon = a.icon;
    sh.smallmap = a.smallmap;
    sh.portrait = a.portrait;
  }
  for (const hero of result.stats.heroes) applyHeroStat(hero);
  for (const hero of result.stats.topHeroes) applyHeroStat(hero);
  for (const hc of result.stats.heroMatchCounts) {
    const a = heroAssets.get(hc.heroId);
    if (!a) continue;
    hc.name = a.name;
    hc.icon = a.icon;
    hc.smallmap = a.smallmap;
    hc.portrait = a.portrait;
  }
  for (const match of result.stats.matches) {
    const a = heroAssets.get(match.detail.heroId);
    if (!a) continue;
    match.detail.heroName = a.name;
    match.detail.heroIcon = a.icon;
    match.detail.heroSmallmap = a.smallmap;
    match.detail.heroPortrait = a.portrait;
  }
  for (const mode of Object.values(result.stats.byMode) as any[]) {
    for (const hero of mode.heroes ?? []) applyHeroStat(hero);
  }
}

export async function stalk(
  roleId: number,
  zoneId: number,
  opts: GuestLoginOptions & { resolveHeroes?: boolean; lang?: string } = {},
): Promise<StalkResult> {
  const session = await gameLogin(opts);
  const errors: Record<string, string> = {};
  try {
    const profile = await session.profile(roleId, zoneId);
    const stats = await session.stats(roleId, zoneId);
    let presence: PlayerPresence | null = null;
    try {
      presence = await session.presence(roleId, zoneId);
      if (presence) {
        if (!profile.lastLogin && presence.lastLogin) {
          profile.lastLogin = presence.lastLogin;
          profile.lastLoginAt = presence.lastLoginAt;
        }
        if (presence.charisma > profile.charisma) {
          profile.charisma = presence.charisma;
        }
      }
    } catch (err) {
      errors.presence = err instanceof Error ? err.message : String(err);
    }
    let album: PlayerAlbum | null = null;
    try {
      album = await session.album(roleId, zoneId);
    } catch (err) {
      errors.album = err instanceof Error ? err.message : String(err);
    }
    let career: CareerRecords | null = null;
    try {
      career = await session.career(roleId, zoneId);
    } catch (err) {
      errors.career = err instanceof Error ? err.message : String(err);
    }
    let history: string[] = [];
    try {
      history = await session.history(roleId, zoneId);
    } catch (err) {
      errors.history = err instanceof Error ? err.message : String(err);
    }
    const result: StalkResult = {
      roleId,
      zoneId,
      profile,
      stats,
      presence,
      album,
      career,
      history,
      errors,
    };
    if (opts.resolveHeroes !== false) {
      const [heroRes, skinRes] = await Promise.allSettled([
        fetchHeroAssets(opts.lang ?? "id"),
        fetchSkinAssets(),
      ]);
      if (heroRes.status === "fulfilled") {
        applyHeroAssets(result, heroRes.value);
      } else {
        errors.heroes = heroRes.reason instanceof Error ? heroRes.reason.message : String(heroRes.reason);
      }
      if (skinRes.status === "fulfilled") {
        applySkinAssets(result, skinRes.value);
      } else {
        errors.skins = skinRes.reason instanceof Error ? skinRes.reason.message : String(skinRes.reason);
      }
      const missingSkins = collectUnresolvedSkinIds(result);
      if (missingSkins.length) {
        const portraits = await resolveFandomSkinPortraits(missingSkins);
        applyFandomSkinPortraits(result, portraits);
      }
    }
    return result;
  } finally {
    session.close();
  }
}
