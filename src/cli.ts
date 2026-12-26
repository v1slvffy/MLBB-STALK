const args = process.argv.slice(2);

function flagValue(list: string[], name: string): string | undefined {
  const idx = list.indexOf(name);
  if (idx >= 0 && idx + 1 < list.length) return list[idx + 1];
  const prefix = `${name}=`;
  const hit = list.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
}

function printUsage(): never {
  console.error(
    [
      "usage:",
      "  bun src/cli.ts stalk <roleId> <zoneId> [--pcap <path>] [--auth <path>] [--guest] [--no-heroes]",
      "  bun src/cli.ts search <nickname> [--pcap <path>] [--auth <path>]",
      "  bun src/cli.ts extract-auth <pcapPath> [outPath=.mlbb-auth.json]",
    ].join("\n"),
  );
  process.exit(1);
}

if (args[0] === "extract-auth") {
  const [, pcapPath, outPath = ".mlbb-auth.json"] = args;
  if (!pcapPath) printUsage();
  const { extractAuthFromPcap, saveAuthBundle } = await import("./game.ts");
  try {
    const bundle = extractAuthFromPcap(pcapPath);
    saveAuthBundle(outPath, bundle);
    console.log(
      JSON.stringify(
        {
          savedTo: outPath,
          clientVersion: bundle.clientVersion,
          zoneId: bundle.zoneId,
          hasCheckUpgrade: Boolean(bundle.checkUpgradeBodyB64),
          hasNetConnect: Boolean(bundle.netConnectBodyB64),
          hasRoleInit: Boolean(bundle.roleInitBodyB64),
          extractedAt: bundle.extractedAt,
        },
        null,
        2,
      ),
    );
  } catch (err) {
    console.error(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    process.exit(2);
  }
  process.exit(0);
}

if (args[0] === "search") {
  const [, ...rest] = args;
  const query = rest.filter((a) => !a.startsWith("--")).join(" ").trim();
  if (!query) printUsage();
  const { searchPlayers } = await import("./game.ts");
  try {
    const results = await searchPlayers(query, {
      authPcap: flagValue(rest, "--pcap"),
      authFile: flagValue(rest, "--auth"),
    });
    console.log(JSON.stringify(results, null, 2));
  } catch (err) {
    console.error(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    process.exit(2);
  }
  process.exit(0);
}

if (args[0] === "stalk" || (/^\d+$/.test(args[0] ?? "") && /^\d+$/.test(args[1] ?? ""))) {
  const rest = args[0] === "stalk" ? args.slice(1) : args;
  const [id, zone, ...flags] = rest;
  if (!id || !zone) printUsage();
  const { stalk } = await import("./game.ts");
  try {
    const result = await stalk(Number(id), Number(zone), {
      authPcap: flagValue(flags, "--pcap"),
      authFile: flagValue(flags, "--auth"),
      forceGuest: flags.includes("--guest"),
      resolveHeroes: !flags.includes("--no-heroes"),
    });
    console.log(JSON.stringify(result, null, 2));
  } catch (err) {
    console.error(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    process.exit(2);
  }
  process.exit(0);
}

printUsage();
