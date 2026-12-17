// Only the in-process LiteSVM and a fresh wallet directory are used here.
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [dir, protocol] = process.argv.slice(2);
const require = createRequire(join(protocol, "package.json"));
const { getAddressEncoder, lamports, some } = require("@solana/kit");
const { USDC_MINT: mint, CLASSIC_TOKEN_PROGRAM, facade, getRewardMintEncoder,
  getServiceListingDecoder, getServiceListingEncoder, AGENC_COORDINATION_PROGRAM_ADDRESS: program } = require("@tetsuo-ai/marketplace-sdk");
const { AgencWallet, serveWallet, startSandbox } = await import(
  pathToFileURL(join(protocol, "packages/agenc-wallet/dist/index.js"))
);
const { connectWallet } = require(join(dir, "client.cjs"));
const sandbox = await startSandbox({ followWallClock: false });
// The stock practice service has a SOL price. Give it a governed price in this private VM.
const listing = await sandbox.addService({
  name: "Poetry", category: "writing", summary: "A short poem.", priceLamports: 2_000_000n, replyPrefix: "A poem.",
});
const original = sandbox.market.svm.getAccount(listing);
const data = getServiceListingEncoder().encode({
  ...getServiceListingDecoder().decode(original.data), price: 2_000_003n, priceMint: some(mint),
});
sandbox.market.svm.setAccount({ ...original, data: Uint8Array.from(data), space: BigInt(data.length) });
const wallet = await AgencWallet.open({
  dataDir: dir, unlockSecret: randomBytes(32),
  chain: sandbox.chain, prices: sandbox.prices, services: sandbox.services,
  earn: {
    executor: { argv: [process.execPath, "-e", "void 0", "{prompt}"], mode: "sandboxed", envAllowlist: [], timeoutMs: 30000 },
    checkExecutionReady: async () => {},
  },
});
const owner = wallet.mainAddress;
sandbox.fund(owner, 5_000_000_000n);
const agent = await wallet.createAgent("Writer");
function put(address, data, programAddress = CLASSIC_TOKEN_PROGRAM) {
  sandbox.market.svm.setAccount({
    address, data: Uint8Array.from(data), programAddress, executable: false,
    lamports: lamports(5_000_000n), space: BigInt(data.length),
  });
}
const key = getAddressEncoder();
const [entry, bump] = await facade.findRewardMintPda(mint);
const currency = Buffer.alloc(82);
currency[44] = 6;
currency[45] = 1;
currency.writeBigUInt64LE(12_345_678n, 36);
put(mint, currency);
put(entry, getRewardMintEncoder().encode({
  mint, decimals: 6, enabled: true, minReward: 1_000_000n, minDeposit: 300_000n, minBond: 600_000n, bump,
}), program);
const funds = Buffer.alloc(165);
funds.set(key.encode(mint));
funds.set(key.encode(owner), 32);
funds.writeBigUInt64LE(12_345_678n, 64);
funds[108] = 1;
put(await facade.rewardAta(owner, mint), funds);

const ownerToken = randomBytes(32).toString("hex");
const socketPath = join(dir, "test.sock");
const server = await serveWallet({ wallet, socketPath, ownerToken, agentExists: id => wallet.hasAgent(id) });
const client = await connectWallet({ socketPath, token: ownerToken });
await client.call("polls.set", { visible: true, looking: true });
process.on("disconnect", async () => {
  client.close();
  await server.close();
  await wallet.close();
  process.exit(0);
});
process.on("message", async ({ id, method, params }) => {
  try {
    const result = await client.call(method, params);
    process.send({ id, answer: { ok: true, result } });
  } catch ({ message, code }) {
    process.send({ id, answer: { ok: false, error: { code, message } } });
  }
});
process.send({ ready: true, agentId: agent.id });
