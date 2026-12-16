# Friction Log — Verified Trader Registry (Phase 0)

Every documentation gap, broken link, SDK/contract inconsistency, or confusing step encountered while researching Primus zkTLS for Phase 0.

---

## 1. Documentation Site (`docs.primuslabs.xyz`)

1. **All `sitemap.xml` and internal doc links return `404 Not Found` without a trailing slash**
   - **What happened:** Fetching URLs listed in `https://docs.primuslabs.xyz/sitemap.xml` or linked in repo READMEs (e.g., `https://docs.primuslabs.xyz/enterprise/zk-tls-sdk/overview`, `https://docs.primuslabs.xyz/build/for-dapp/install`) returned `404 Not Found` from `nginx/1.30.7`. Appending a trailing `/` (e.g., `https://docs.primuslabs.xyz/enterprise/zk-tls-sdk/overview/`) returned `200 OK`.
   - **Links:**
     - https://docs.primuslabs.xyz/sitemap.xml
     - https://docs.primuslabs.xyz/enterprise/zk-tls-sdk/overview/
     - https://docs.primuslabs.xyz/build/for-dapp/install/

2. **Quickstart page documents a deprecated `@padolabs/mpctls-js-sdk` API**
   - **What happened:** The Enterprise zkTLS Quick Start page still documents `@padolabs/mpctls-js-sdk`, `initAttestation`, and EIP-712 / EAS `sendToChain` payloads rather than `@primuslabs/zktls-js-sdk` (`PrimusZKTLS`, `generateRequestParams`, `sign`, `startAttestation`). The actual current API is instead on the Test Example, Production Example, and API Reference pages.
   - **Links:**
     - https://docs.primuslabs.xyz/enterprise/zk-tls-sdk/quickstart/
     - https://docs.primuslabs.xyz/enterprise/zk-tls-sdk/production/
     - https://docs.primuslabs.xyz/enterprise/zk-tls-sdk/zktls-js-sdk-api/

3. **Solidity Supported Networks page contains `0x0000` placeholder addresses**
   - **What happened:** The `solidity/support/` page lists `0x0000` for every mainnet and testnet (including Sepolia), whereas real deployed proxy addresses are on the `solidity/overview/` page (`0x3760aB354507a29a9F5c65A66C74353fd86393FA` on Sepolia).
   - **Links:**
     - https://docs.primuslabs.xyz/enterprise/zk-tls-sdk/solidity/support/
     - https://docs.primuslabs.xyz/enterprise/zk-tls-sdk/solidity/overview/

4. **Legacy `/build/primus-extension/...` and `/primus-network/alphanet/tutorials` URLs 404 without slash / unclear status**
   - **What happened:** Several paths listed in `sitemap.xml` (and homepage links such as `/primus-network/alphanet/tutorials` and `/primus-network/understand-primus-network`) returned `404 Not Found` without a trailing slash; `/build/overview/` also timed out on the first request before succeeding on retry.
   - **Links:**
     - https://docs.primuslabs.xyz/
     - https://docs.primuslabs.xyz/build/overview/

5. **Two competing SDK families (`zktls-js-sdk` vs `network-js-sdk`) with incompatible chains and attestation shapes**
   - **What happened:** `@primuslabs/network-js-sdk` only supports `[84532, 8453, 133, 177]` (Base Sepolia, Base, HashKey) and uses on-chain `submitTask` + `attest()` returning an array with `AttestationInContract` (`request: AttNetworkRequest[]`, `responseResolve` spelled with an `s`). `@primuslabs/zktls-js-sdk` is the enterprise SDK that uses `appId`/`appSecret` signing and returns a single `Attestation` (`request: AttNetworkRequest`, `reponseResolve` spelled without `s`) matching Sepolia's `IPrimusZKTLS`.
   - **Links:**
     - https://docs.primuslabs.xyz/build/for-dapp/network-js-sdk-api/
     - https://docs.primuslabs.xyz/enterprise/zk-tls-sdk/zktls-js-sdk-api/

6. **Unclear production domain whitelist requirement & undocumented paid pricing / exact rate limits**
   - **What happened:** The quickstart page mentions registering the dApp's domain in a Primus whitelist for production usage, which is not mentioned on the newer `production/` or API reference pages. Quota is documented as 100 free proofs per `appId` (with `-1002003`..`-1002005` quota errors and `00000` rate-limit error), but paid pricing tiers and exact requests-per-second/minute rate limits are not documented.
   - **Links:**
     - https://docs.primuslabs.xyz/enterprise/zk-tls-sdk/quickstart/
     - https://docs.primuslabs.xyz/enterprise/zk-tls-sdk/overview/
     - https://docs.primuslabs.xyz/enterprise/error-code/

---

## 2. Smart Contracts (`@primuslabs/zktls-contracts`)

1. **Sepolia registered attestor (`0xdb736b...`) does NOT match `zktls-js-sdk`'s hardcoded `PADOADDRESSMAP.production` (`0x5Ed317...`)**
   - **What happened:** Querying `0x3760aB354507a29a9F5c65A66C74353fd86393FA` on Sepolia via `https://1rpc.io/sepolia` showed `owner() = 0xdb736b13e2f522dbe18b2015d0291e4b193d8ef6` and `_attestors(0) = 0xdb736b13e2f522dbe18b2015d0291e4b193d8ef6`, while `_attestorsMapping(0x5Ed3176045F68617B0958a61ac1868875C98C14d)` returned zero (`address(0)`). Meanwhile, `@primuslabs/zktls-js-sdk@0.3.16` (`src/config/constants.ts`) and `@primuslabs/zktls-core-sdk@0.3.9` (`src/config/env.ts`) hardcode `production = 0x5Ed3176045F68617B0958a61ac1868875C98C14d`, whereas `docs.primuslabs.xyz/enterprise/multi-url/` shows a sample attestation signed by `0xdb736b13e2f522dbe18b2015d0291e4b193d8ef6`. If the extension signs with `0xdb736b...`, `primusZKTLS.verifyAttestation()` in JS returns `false`; if it signs with `0x5Ed3...`, Sepolia `verifyAttestation()` will revert with `"Invalid signature"`. Must be tested with a real proof in Phase 1.
   - **Links:**
     - https://github.com/primus-labs/zktls-js-sdk/blob/main/src/config/constants.ts
     - https://github.com/primus-labs/zktls-core-sdk/blob/main/src/config/env.ts
     - https://github.com/primus-labs/zktls-contracts/blob/main/broadcast/PrimusZkTLS.s.sol/11155111/run-latest.json

2. **`IPrimusZKTLS.sol` NatSpec claims checks that `PrimusZKTLS.sol` does NOT perform**
   - **What happened:** The NatSpec docstring on `IPrimusZKTLS.verifyAttestation` states *"The data must match the provided request and response structure"* and *"The attestation must not be expired (based on its timestamp)"*, but `PrimusZKTLS.verifyAttestation` only checks `signatures.length == 1`, `signature.length == 65`, `v` is 27/28, and `ecrecover(encodeAttestation(attestation), ...)` is in `_attestors`. Relying on the docstring without reading `PrimusZKTLS.sol` would leave a contract completely vulnerable to stale proofs, wrong URLs, wrong recipients, and multi-URL injection.
   - **Links:**
     - https://github.com/primus-labs/zktls-contracts/blob/main/src/IPrimusZKTLS.sol
     - https://github.com/primus-labs/zktls-contracts/blob/main/src/PrimusZKTLS.sol

3. **Field typo `reponseResolve` in Solidity struct and SDK**
   - **What happened:** Both `IPrimusZKTLS.sol` and `@primuslabs/zktls-js-sdk` spell the field `reponseResolve` (missing `s`), whereas `network-js-sdk` / `AttestationInContract` spells it `responseResolve` and `additionParams` multi-URL keys spell it `reponseResolves[1][0]`.
   - **Links:**
     - https://github.com/primus-labs/zktls-contracts/blob/main/src/IPrimusZKTLS.sol
     - https://docs.primuslabs.xyz/enterprise/multi-url/

4. **`npm` package `@primuslabs/zktls-contracts@0.1.0` lags behind GitHub `main` (`0.2.0`), omits `utils/`, and has a different `initialize()` signature**
   - **What happened:** The latest npm release (`0.1.0`) only contains `src/IPrimusZKTLS.sol` and `src/PrimusZKTLS.sol`; it does not include `src/utils/JsonParser.sol`, `src/utils/StringUtils.sol`, or `src/zkCredential/`. Furthermore, `@primuslabs/zktls-contracts@0.1.0` defines `initialize(address _owner)` which both sets `owner()` AND calls `setupDefaultAttestor(_owner)` (adding the deployer as `_attestors[0]`!), whereas GitHub `main` (`0.2.0`) changed it to `initialize(address _owner, Attestor[] calldata initialAttestors)`. Any standalone deployment using the npm package must call `setAttestor` for `0x5Ed3...` and `removeAttestor(deployer)` so the deployer cannot sign attestations. (Note: `JsonParser.extractValue` in GitHub `main` also does naive substring matching and is unsafe for adversarial JSON, so we should write our own strict parser anyway.)
   - **Links:**
     - https://registry.npmjs.org/@primuslabs/zktls-contracts
     - https://github.com/primus-labs/zktls-contracts/blob/main/src/PrimusZKTLS.sol
     - https://github.com/primus-labs/zktls-contracts/blob/main/src/utils/JsonParser.sol

5. **Case mismatch in `zktls-contracts` broadcast path vs script name**
   - **What happened:** `script/PrimusZKTLS.s.sol` and `README.md` use uppercase `ZKTLS`, while the Sepolia deployment folder under `broadcast/` is `PrimusZkTLS.s.sol` (lowercase `k`), causing a 404 when guessing the raw GitHub URL before listing directory contents.
   - **Links:**
     - https://github.com/primus-labs/zktls-contracts/tree/main/broadcast

---

## 3. SDK (`@primuslabs/zktls-js-sdk`) & Templates

1. **`sign()` hashes a hex string as UTF-8 inside `ethers.Wallet.signMessage()`**
   - **What happened:** In `zktls-js-sdk/src/index.ts`, `sign()` computes `const messageHash = ethers.utils.keccak256(new TextEncoder().encode(signParams))` and passes the `"0x..."` string directly to `wallet.signMessage(messageHash)` (signing the 66-byte UTF-8 hex string via EIP-191 rather than `arrayify(messageHash)`). Re-implementing signing without `primusZKTLS.sign()` is error-prone.
   - **Links:**
     - https://github.com/primus-labs/zktls-js-sdk/blob/main/src/index.ts

2. **`timestamp` is in milliseconds, not seconds**
   - **What happened:** `AttRequest` sets `timestamp = +new Date()` (Unix ms) and attestations return millisecond timestamps (e.g., `1766389694836` in `multi-url` docs), even though `IPrimusZKTLS.sol` only types it as `uint64` without noting units. Comparing directly against Solidity `block.timestamp` (seconds) without `/ 1000` will fail.
   - **Links:**
     - https://github.com/primus-labs/zktls-js-sdk/blob/main/src/classes/AttRequest.ts
     - https://docs.primuslabs.xyz/enterprise/multi-url/

3. **Extra `.count` keys in `attestation.data` and multi-URL `additionParams` smuggling risk**
   - **What happened:** The `multi-url` doc example shows `data` containing `"<keyName>.count":"1"` alongside `"<keyName>"`, and `additionParams` carrying `requests[1].url` / `reponseResolves[1][0]...` whose values are merged into the same `data` JSON object. It is unclear whether single-URL templates via `zktls-js-sdk` also emit `.count` keys, and contracts that do not block `requests[1]` in `additionParams` risk secondary-URL data injection.
   - **Links:**
     - https://docs.primuslabs.xyz/enterprise/multi-url/
     - https://github.com/primus-labs/zktls-contracts/blob/main/src/zkCredential/PrimusZkCredential.sol

4. **No public unauthenticated API to inspect template schemas (e.g. `Binance Account Ownership`)**
   - **What happened:** `https://api.padolabs.org/public/template/369e1db8-47c9-4dc6-85b5-037cd02d3383` returned `404 Not Found`. Template schemas (URL, method, `parsePath`, `keyName`) can only be viewed by signing into the Primus Developer Hub (`https://dev.primuslabs.xyz`). As a result, the template ID, endpoint URL, `parsePath`, and `keyName` for "Binance Account Ownership" cannot be verified from public docs alone.
   - **Links:**
     - https://dev.primuslabs.xyz/marketplace
     - https://github.com/primus-labs/zktls-demo/blob/main/cex-example/src/App.jsx

---

## 4. Phase 1A Spike Tooling & Environment Findings

1. **`api/package.json` requires `"type": "module"` and `"overrides": { "uuid": "11.1.0" }`**
   - **What happened:** `@primuslabs/zktls-js-sdk@0.3.16` is published as ESM (`"type": "module"`), and pulls `uuid@^11.0.4`. Setting `"type": "module"` and `"overrides": { "uuid": "11.1.0" }` in `api/package.json` resolved `uuid@11.1.0` cleanly and passed Node/Vite ESM loading tests.
   - **Links:**
     - https://github.com/primus-labs/zktls-js-sdk/blob/main/package.json

2. **Public Sepolia RPC flakiness (`1rpc.io/sepolia` HTTP 400 on `encodeAttestation`, `publicnode` timeout, `drpc` 400)**
   - **What happened:** During `spike/verify-on-sepolia.ts` testing, `https://1rpc.io/sepolia` intermittently returned HTTP `400` on `encodeAttestation(attestation)` while succeeding on `verifyAttestation(attestation)`, and earlier rate-limited rapid `eth_call` requests with HTTP `429`. Switching `verify-on-sepolia.ts` to `viem`'s `fallback(...)` across multiple Sepolia RPCs (with optional `SEPOLIA_RPC_URL` override) resolved this.

3. **Windows PowerShell UTF-8 BOM breaks `JSON.parse()`**
   - **What happened:** PowerShell 5.1 `Out-File -Encoding utf8` prepends a UTF-8 BOM (`\uFEFF`), causing `JSON.parse()` in `spike/verify-on-sepolia.ts` to throw `SyntaxError: Unexpected token` if a JSON file is written/saved with BOM on Windows. Stripping leading `/^\uFEFF/` in `verify-on-sepolia.ts` prevents this.

4. **npm 12 `allowScripts` warnings & Vite/wagmi build warnings**
   - **What happened:** `npm 12.2.1` blocked postinstall scripts for `esbuild`, `bufferutil`, `utf-8-validate`, and `keccak` (`npm warn install-scripts`). Vite and `tsx` still ran via platform optional binaries (`@esbuild/win32-x64`), and `vite build` emitted harmless Rollup `/*#__PURE__*/` comment-position warnings inside `wagmi`/`ox`/`zod`. Also note `@types/react-dom@^18.3.11` does not exist on npm (`^18.3.0` is required for React 18).

5. **Account-linking & numeric UID privacy caveat (documented per Phase 1A decisions)**
   - **What happened:** Using `attConditions` `op: "SHA256"` on the Binance Account Ownership proof keeps the raw Binance UID out of public Sepolia transaction calldata, though 8–10 digit numeric UIDs remain brute-forceable offline if an attacker knows `SHA256(uid)`. Submitting the Account Ownership proof and Spot PnL proof in one transaction with timestamps within 10 minutes reduces casual abuse, but without a multi-URL proof or a shared UID in both templates, a user could theoretically log into two different Binance accounts during the 10-minute window (session-mixing limitation).

6. **`primusZKTLS.init()` hangs forever when Primus Chrome extension background/content bridge disconnects (`Could not establish connection. Receiving end does not exist`)**
   - **What happened:** After clicking **Get PnL proof**, `primusZKTLS.init(appId)` saw `window.primus` present, posted `initAttestation` via `window.postMessage`, and hung indefinitely while Chrome logged `"Could not establish connection. Receiving end does not exist"` thousands of times. Inspecting `@primuslabs/zktls-js-sdk` `src/index.ts` confirms `init()` has no timeout on its `window.addEventListener("message", ...)` promise, and `startAttestation()` leaves `_attestLoading = true` if it never resolves.
   - **Workaround:** Added explicit timeouts (15s on `init()`, 15s on `/api/primus-sign`, 150s on `startAttestation()`), step-by-step console/UI logging, and instance reset on failure so retries don't hit `00003` ("Verification is in progress"). Users hitting this error should open/unlock the Primus extension in Chrome (`>= v0.3.15`) and hard-refresh the dApp tab (`Ctrl+Shift+R`).
   - **Links:**
     - https://github.com/primus-labs/zktls-js-sdk/blob/main/src/index.ts

---

## 5. Phase 1A Real-Proof Verification & Sepolia Verifier Mismatch

1. **Confirmed root cause of Sepolia `verifyAttestation` `REVERT -> Invalid signature`: Primus rotated mainnets to `0x5Ed3...` on 2026-10-14 without updating Sepolia**
   - **What happened:** Running `spike/verify-on-sepolia.ts` on the real `spike/pnl-attestation.json` showed:
     - Local `encodeAttestation` digest and Sepolia on-chain `encodeAttestation` digest matched identically (`0x72ba96e13428ba4fc41161ec46db130b9d82f1437e449e332388fc7aa7b972e0`).
     - Recovered signer from `signatures[0]` is `0x5Ed3176045F68617B0958a61ac1868875C98C14d`.
     - On Sepolia `0x3760aB354507a29a9F5c65A66C74353fd86393FA`, `_attestors` has length `1` and only holds `0xDB736B13E2f522dBE18B2015d0291E4b193D8eF6` (`"https://primuslabs.xyz/"`). Neither `0x5Ed3176045F68617B0958a61ac1868875C98C14d` (production signer) nor `0xe02bd7a6c8aa401189aebb5bad755c2610940a73` (`development` signer) is in `_attestorsMapping`.
     - Checking git history confirmed `zktls-js-sdk` commit `33c727b` (`2026-10-14T08:17:05Z`, `"configure: signer address (production)"`) changed `PADOADDRESSMAP.production` from `0xDB736B13E2f522dBE18B2015d0291E4b193D8eF6` to `0x5Ed3176045F68617B0958a61ac1868875C98C14d`.
     - Checking other deployments via `eth_call` confirmed **Base Mainnet** (`0xCE7cefB3B5A7eB44B59F60327A53c9Ce53B0afdE`) and **BSC Mainnet** (`0xF24199D5D431bE869af3Da61162CbBb58C389324`) DO have `0x5Ed3176045F68617B0958a61ac1868875C98C14d` registered, whereas **Sepolia** (`0x3760aB354507a29a9F5c65A66C74353fd86393FA`), **Base Sepolia** (`0xCE7cefB3B5A7eB44B59F60327A53c9Ce53B0afdE`), and **BSC Testnet** (`0xBc074EbE6D39A97Fb35726832300a950e2D94324`) do NOT.
   - **Links:**
     - https://github.com/primus-labs/zktls-js-sdk/commit/33c727b
     - https://docs.primuslabs.xyz/enterprise/zk-tls-sdk/solidity/overview/

2. **No alternate Sepolia verifier address or testnet-specific `proxytls` attestor exists in Primus docs**
   - **What happened:** Checked `docs.primuslabs.xyz/enterprise/zk-tls-sdk/solidity/overview/`, `zktls-js-sdk-api/`, and `primus-labs/zktls-contracts`. `0x3760aB354507a29a9F5c65A66C74353fd86393FA` is the only Sepolia verifier address for Dev Hub templates, and there is no documented testnet-specific `proxytls` attestor or mode (`env: 'development'` uses `api-dev.padolabs.org` and `0xe02bd7...`, which is also absent from Sepolia `0x3760aB...`).

3. **Real Binance `spot-statistics` (`369e1db8-47c9-4dc6-85b5-037cd02d3383`) attestation shape differed from `GET`/empty-body assumptions**
   - **What happened:** The live proof showed `request.method = "POST"`, `request.body` length `16`, `data` keys `['spotPnlRate']` (no `.count` key), `attConditions = '[{"op":"REVEAL_STRING","field":"$.data.cumulativeCurrMonth.spotPnlRate","reveal_id":"spotPnlRate"}]'`, `additionParams = '{"algorithmType":"proxytls"}'`, and `timestamp` in Unix milliseconds.

4. **`https://rpc.sepolia.org` returns HTTP 404**
   - **What happened:** Removed `https://rpc.sepolia.org` from `spike/verify-on-sepolia.ts`; kept `https://ethereum-sepolia-rpc.publicnode.com` and `https://1rpc.io/sepolia` with per-call RPC logging.

5. **Ownership proof uses data key `"SHA256($.data.userId)"`, and PnL and ownership proofs cannot be cryptographically linked to the same Binance account.**

---

## 6. Phase 2 Registry Contract & Parser Findings

1. **`IPrimusZKTLS` omits `encodeAttestation`, forcing re-implementation for replay protection**
   - **What happened:** `@primuslabs/zktls-contracts/src/IPrimusZKTLS.sol` only exposes `verifyAttestation(Attestation calldata)`, even though `PrimusZKTLS.sol` implements `encodeAttestation`. To compute replay digests reliably against any `IPrimusZKTLS` verifier implementation (and prevent signature malleability), `AttestationParser.sol` re-implements Primus's `encodeAttestation` packing directly.

2. **`Attestation.data` returns raw JSON strings with `SHA256(...)` key naming and signed decimal strings**
   - **What happened:** Solidity has no native JSON parser or decimal parser. Real Primus output puts signed decimal strings (`"-0.01180000"`) under `"spotPnlRate"` and hashes under `"SHA256($.data.userId)"` (ignoring `reponseResolve[0].keyName: "userId"`). Naively scanning substrings can be fooled by escaped decoy values in other JSON fields, requiring a dedicated structural JSON scanner + strict `1e8` signed decimal parser + 64-hex `bytes32` parser in `AttestationParser.sol`.

3. **Real Binance fixtures captured ~24h apart vs. 10m/15m on-chain freshness rules**
   - **What happened:** `spike/pnl-attestation.json` (`1797018964509` ms) and `spike/ownership-attestation.json` (`1797106207813` ms) were captured ~24.2 hours apart during Phase 1A, whereas production `TraderRegistry` enforces `maxProofAge = 15 minutes` and `maxPairWindow = 10 minutes`. Frontend UX must capture both proofs sequentially in one flow and submit right away.

4. **OpenZeppelin Contracts v5.6 requires `solc >= 0.8.24` with `evmVersion: "cancun"` for `mcopy`**
   - **What happened:** `@openzeppelin/contracts@^5.1.0` resolved to `5.6.0` (which uses `pragma solidity ^0.8.24` and Cancun's `mcopy` opcode in `Bytes.sol`), whereas `@primuslabs/zktls-contracts` uses `^0.8.20` and `hardhat.config.ts` originally targeted `0.8.20`. Updating `contracts/hardhat.config.ts` to `0.8.24` with `evmVersion: 'cancun'` compiles both `@primuslabs/zktls-contracts` and OpenZeppelin `5.6.0` cleanly for Sepolia.

---

## 7. Phase 3 Frontend & Serverless Findings

1. **Event-scanning `eth_getLogs` on Sepolia public RPCs requires bounded block chunks from deploy block**
   - **What happened:** Public Sepolia RPCs reject unbounded `fromBlock: 0n` `eth_getLogs` calls (block-range caps vary per provider). Configuring `VITE_REGISTRY_START_BLOCK=12325153` and scanning in `25,000`-block chunks (shrinking dynamically down to `2,000` on RPC limit errors) keeps leaderboard queries reliable without a separate indexer.

2. **Decoupling frontend builds from gitignored `contracts/artifacts/`**
   - **What happened:** `contracts/artifacts/` is gitignored, so importing the ABI directly from `contracts/artifacts/` breaks CI/Vercel frontend builds unless Hardhat compiles first. Added `contracts/scripts/export-abi.mjs` (`npm --prefix contracts run export-abi`) to commit [TraderRegistry.abi.json](frontend/src/contracts/TraderRegistry.abi.json) directly inside `frontend/src/contracts/`.

3. **Vercel deployment layout across `frontend/` and `api/`**
   - **What happened:** Keeping `PRIMUS_APP_SECRET` out of the browser requires `api/primus-sign.ts` and its own dependencies (`api/package.json` with `uuid` override `11.1.0`) alongside `frontend/`, so root `vercel.json` installs both workspaces and builds `frontend/dist`.

---

## 8. Phase 4A Threshold & KYC Spike Findings

1. **`>` threshold proof for a FALSE condition returns error `00104` `"Verification requirements not met"` and no proof**
   - **What happened:** Running `op: ">"` with threshold `"0"` returned `ZkAttestationError` code `00104` (`"Verification requirements not met."`) and no proof. Because no proof is returned when the condition is FALSE, `TraderRegistry` cannot store a `Tier.None` verification record from a failed `>` threshold check alone.

2. **A TRUE `>` threshold proof has `data` `"{}"` and `reveal_id` `null`, so it reveals nothing**
   - **What happened:** Threshold `"-0.05"` produced a proof (TRUE) for a PnL of about `-0.0118`, which a text comparison would have rejected, so the comparison appears numeric. The returned attestation had `reponseResolve[0].keyName = ""`, `data = "{}"`, and `attConditions = '[{"op":">","field":"$.data.cumulativeCurrMonth.spotPnlRate","value":"-0.05","reveal_id":null}]'`.

3. **Binance KYC (`9859330b-b94f-47a4-8f13-0ca56dabe273`) hashes `userId` to the same Account Ownership hash, so KYC can serve as the ownership proof**
   - **What happened:** Using separate conditions `[{"field":"userId","op":"SHA256"},{"field":"kycStatus","op":"REVEAL_STRING"},{"field":"passKycLevel","op":"REVEAL_STRING"}]` revealed `kycStatus: "1"` and `passKycLevel: "INTERMEDIATE"` in plain text while producing the exact same `SHA256($.data.userId)` hash (`9e2d061607680d55e0563cacecf5233e1a260c43d24bd9d6088e942a599ad34f`) as `contracts/test/fixtures/ownership-attestation.json`. This lets V2 replace the separate ownership proof with the Binance KYC proof.
