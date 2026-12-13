# Verified Trader Registry (Sepolia)

On-chain zkTLS trading performance registry built on **Ethereum Sepolia** using **Primus zkTLS**. Traders prove cumulative monthly Binance Spot PnL tier and Binance account ownership without exposing CEX API keys or storing exact PnL figures on-chain.

---

## Live Sepolia Addresses

- **TraderRegistry:** `0xD1D6166b28240472dA3daD30056408F8801afD95` (deploy block `12325153`, [Etherscan](https://sepolia.etherscan.io/address/0xD1D6166b28240472dA3daD30056408F8801afD95))
- **PrimusZKTLS Verifier (standalone Sepolia):** `0x6EBA6Bf1c4C736716327e56BEE240C98C2fbD915` ([Etherscan](https://sepolia.etherscan.io/address/0x6EBA6Bf1c4C736716327e56BEE240C98C2fbD915))

---

## Architecture (`contracts/contracts/`)

- [`TraderRegistry.sol`](contracts/contracts/TraderRegistry.sol) — Main registry, soulbound ERC-721 (`Verified Trader Badge`), and `ITraderGate` implementation:
  - Calls `IPrimusZKTLS.verifyAttestation` through an owner-swappable `verifier` (`setVerifier(address)`), allowing seamless migration from our standalone Sepolia `PrimusZKTLS` verifier to Primus's official Sepolia verifier once its attestor list is updated.
  - Validates `recipient == msg.sender`, `request.url`, `request.header == ""`, `request.method`, `request.body`, single `reponseResolve[0].parsePath`, and `attConditions` against owner-configurable per-exchange specs (`EXCHANGE_BINANCE = keccak256("BINANCE")`).
  - Converts Primus millisecond timestamps to seconds, enforces proof freshness (`maxProofAge`, default `15 minutes`), pair closeness (`maxPairWindow`, default `10 minutes`), and canonical `encodeAttestation` digest replay protection (`usedProofDigests`).
  - Parses signed decimal `spotPnlRate` strings on-chain at `1e8` precision without storing or emitting the exact PnL.
  - Classifies `Tier` (`None`, `Bronze` > `0%`, `Silver` >= `5%`, `Gold` >= `15%`), expires records after `recordDuration` (default `30 days`), links `SHA256($.data.userId)` 1:1 to a wallet across all tiers, and mints a non-transferable soulbound ERC-721 badge only for `Bronze` or higher.
- [`ITraderGate.sol`](contracts/contracts/ITraderGate.sol) & [`TraderGated.sol`](contracts/contracts/TraderGated.sol) — Downstream protocol interface and abstract base contract exposing `onlyTier(Tier)` and `getTier` / `hasTier` / `isVerified`.
- [`libs/AttestationParser.sol`](contracts/contracts/libs/AttestationParser.sol) — Canonical attestation hashing, strict top-level JSON string extraction, `1e8` signed decimal parsing, and 64-hex `bytes32` parsing.

---

## Owner powers

The contract owner has five administrative powers (and cannot revoke/burn already-minted badges or edit existing users' linked hashes or active expiry times):

1. **Change the verifier (`setVerifier`):** Point the registry to a different `IPrimusZKTLS` contract (for example, moving from our standalone Sepolia verifier to Primus's official one once updated, or a permissive/reverting contract if an owner key is compromised).
2. **Change exchange rules (`setExchangeConfig`):** Enable or disable an exchange (such as pausing `BINANCE` for new verifications), add new exchanges, or change the expected URL, method, body, parse path, data key, and `attConditions` for future proofs.
3. **Change tier thresholds (`setTierThresholds`):** Adjust the PnL cutoffs for Bronze, Silver, and Gold for future verifications (existing verified traders keep their current tier until renewal).
4. **Change timing windows (`setTimingConfig`):** Adjust how old a proof can be (`maxProofAge`), how far apart the PnL and ownership proofs can be (`maxPairWindow`), and how long a registration lasts (`recordDuration`) for future submissions.
5. **Transfer or give up ownership (`transferOwnership` / `renounceOwnership`):** Hand admin control to another wallet or multisig, or lock all settings permanently by renouncing ownership.

---

## Known limits

- **PnL and ownership proofs cannot be tied to the same Binance account:** Primus generates one proof per HTTPS request, so the Spot PnL proof and Account Ownership proof are two separate sessions. `TraderRegistry` requires both proofs within a 10-minute window (`maxPairWindow`), which deters casual abuse, but a user switching Binance logins during that window cannot be prevented on-chain without multi-URL Primus support.
- **Lost wallet key keeps its Binance account linked forever:** Once a wallet links a `SHA256($.data.userId)` hash, there is no unlink or account-recovery function—if that wallet's private key is lost, that Binance account hash stays permanently bound to the lost wallet.
- **Self-deployed verifier on Sepolia:** Primus's official Sepolia `PrimusZKTLS` (`0x3760aB354507a29a9F5c65A66C74353fd86393FA`) does not trust Primus's current production attestor signer (`0x5Ed3176045F68617B0958a61ac1868875C98C14d`) yet. Until Primus updates Sepolia, `TraderRegistry` uses our standalone Sepolia `PrimusZKTLS` (`0x6EBA6Bf1c4C736716327e56BEE240C98C2fbD915`), and `setVerifier` lets the owner switch back later.
- **Proofs expire after 15 minutes (`maxProofAge = 15 minutes`):** The frontend must generate both proofs in one continuous flow and submit the transaction right away.

---

## Run it yourself

1. **Install dependencies:**
   ```powershell
   npm --prefix contracts install
   npm --prefix api install
   npm --prefix frontend install
   ```
2. **Configure environment variables:**
   Copy `.env.example` to `.env` and fill in your Primus Developer Hub `PRIMUS_APP_ID` / `VITE_PRIMUS_APP_ID`, `PRIMUS_APP_SECRET`, `VITE_TEMPLATE_PNL`, `VITE_TEMPLATE_OWNERSHIP`, `VITE_REGISTRY_ADDRESS=0xD1D6166b28240472dA3daD30056408F8801afD95`, and `VITE_REGISTRY_START_BLOCK=12325153`.
3. **Run local dev server** (requires Chrome with the Primus extension `>= v0.3.15` and MetaMask on Ethereum Sepolia):
   ```powershell
   npm --prefix frontend run dev
   ```
4. **Run tests & builds:**
   ```powershell
   npm --prefix contracts run compile
   npm --prefix contracts test
   npm --prefix contracts run typecheck
   npm --prefix api run typecheck
   npm --prefix frontend run build
   ```
