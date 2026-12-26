# ml-stalk

stalk profil MLBB lengkap. basis Bun, zero dependency. ada CLI, Web UI, HTTP API.

datanya langsung dr protokol TCP biner in-game, jd yg kebaca dalem: profil, rank, stat per mode, rekor karier, hero, riwayat match, kolektor + galeri skin, album, affinity/lovers, pengunjung terakhir, cari nickname.

## fitur

- profil: nama, level, avatar, squad, title, region, bio, credit/achievement score, charisma, likes, followers/following, perkiraan tgl akun dibuat, login & match terakhir, versi client
- rank & stat: rank skrg/tertinggi, peak points, total match, WR, MVP/Lose MVP, Savage/Maniac/Triple, rata² KDA, teamfight, gold/mnt, dmg/taken/turret, breakdown per mode
- rekor karier: All-Time, Classic, Ranked
- hero & match: stat semua hero, favorit, andalan, showcase, mastery, hero terakhir, 10 match terakhir + battleId history
- skin: tier kolektor, poin/progress, jumlah per kualitas, pajangan, semua skin + tgl dapet + gambar, rekap kategori & efek battle
- album & relasi: foto album, affinity/lovers, pengunjung terakhir
- cari akun dr nickname
- aset 3 lapis: Moonton GMS + MLBBDex + Fandom API (fallback portrait/painted skin)

## install

```bash
curl -fsSL https://bun.sh/install | bash
git clone https://github.com/v1slvffy/MLBB-STALK.git
cd MLBB-STALK
```

## auth PCAP (android)

1. install PCAPdroid (Play Store), target traffic set ke file PCAP
2. target apps: cm MLBB (com.mobile.legends). TLS decryption jgn dinyalain
3. tutup MLBB total dulu (force stop). penting, klo udh kebuka fase login gk kerekam
4. PCAPdroid Start → buka MLBB sampe lobby → Stop → simpen .pcap-nya
5. copy ke proyek:

```bash
mkdir -p captures
cp /path/ke/PCAPdroid_xxx.pcap captures/
```

terus pilih:

- biarin di captures/, otomatis kepake yg terbaru
- atau ekstrak jd .mlbb-auth.json (~3 KB, chmod 600), pcap gede boleh dihapus. ini yg gw saranin buat VPS:

```bash
bun run extract-auth captures/PCAPdroid_xxx.pcap .mlbb-auth.json
```

prioritas auth: `--auth`/`MLBB_AUTH_FILE` → `--pcap`/`MLBB_AUTH_PCAP` → `.mlbb-auth.json` → pcap terbaru di `captures/` → guest acak (klo `--guest`/gk ada bahan)

## CLI

```bash
bun run stalk 1918387112 19075
bun run stalk 1918387112 19075 > hasil.json
bun run search "Gordon"
bun run extract-auth captures/PCAPdroid_xxx.pcap .mlbb-auth.json
```

## Web UI & API

```bash
bun run web
# ganti port/host:
HOST=127.0.0.1 PORT=3000 bun src/web.ts
```

buka `http://localhost:8080`. mode ID bs tempel `1918387112 (19075)` langsung, server keisi otomatis. mode Nickname tinggal klik Stalk. Refresh = maksa data live, abaikan cache 3 mnt.

API:

```bash
curl -s http://localhost:8080/api/health
curl -s "http://localhost:8080/api/search?q=Gordon"
curl -s "http://localhost:8080/api/stalk?id=1918387112&zone=19075"
curl -s "http://localhost:8080/api/stalk?id=1918387112&zone=19075&refresh=1"
```

status: `200` ok, `400` param salah, `404` akun gk ketemu, `502` server game error.

sesi TCP dipake ulang antre serial, putus/idle >90 dtk reconnect sendiri. cache profil 3 mnt (max 100), hero GMS 1 jam, katalog skin 6 jam.

## struktur

```
├── LICENSE
├── package.json
├── .gitignore
├── captures/        # pcap lokal, diabaikan git
└── src/
    ├── game.ts     # codec SDP, framing zstd, ekstrak PCAP, sesi TCP, opcode, aset
    ├── cli.ts      # stalk, search, extract-auth
    ├── web.ts      # Web UI + API
    └── public/     # index.html, app.js, styles.css
```

## protokol

- codec SDP mirip TARS, header 1 byte (type << 4) | tag
- framing zstd: 0x10 + panjang u24 BE, payload >64 KB aman
- alur: auth login.ml.youngjoygame.com:30021 → checkUpgrade → netConnect → roleInit → query

| fitur | req | res |
| --- | --- | --- |
| auth & upgrade | 0x70000501 | 0x70000201, 0x70000601 |
| handshake zone | 0x7000914e, 0x7000f54e | 0x7000924e, 0x7000f64e |
| profile | 0x70009f4f | 0x7000a04f |
| stats | 0x7000d694 | 0x7000d794 |
| history | 0x7000d895 | 0x7000d995 |
| search | 0x70009157 | 0x70009257 |
| presence | 0x7000ea59 | 0x7000eb59 |
| album | 0x7000ddc9 | 0x7000dec9 |
| career | 0x7000a14f | 0x7000b04f |

aset: GMS api.gms.moontontech.com (hero), MLBBDex mlbbdex.com/en/skins/calendar/skins.json (skin, ID <=4 digit +1000), Fandom API (fallback, batch 50/request)

## disclaimer

MIT, liat [LICENSE](LICENSE).