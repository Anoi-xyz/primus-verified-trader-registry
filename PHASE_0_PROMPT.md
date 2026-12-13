# PHASE 0 (planning only, write NO code). Project: "Verified Trader Registry"

## GROUND RULES
- Windows PowerShell commands only. Explain things in plain English.
- NEVER invent Primus APIs, function names or data layouts. Read the real docs and repos, and say "unclear" when something is not documented.
- Secrets (Primus App Secret, private keys) only ever go in .env, never in code, chat, logs or git.
- Keep a file FRICTION_LOG.md listing every doc gap, confusing step or bug you hit, with links.

## PROJECT
A trader proves real exchange PnL with Primus zkTLS (no API keys shared). A Sepolia smart contract verifies the proof and stores a tier per wallet (None, Bronze above 0%, Silver 5%+, Gold 15%+, owner-configurable). Other contracts can ask "is this wallet at least Gold?".

Templates: Binance 30-Day Spot Account PnL Rate (template ID 369e1db8-47c9-4dc6-85b5-037cd02d3383, field spotPnlRate, JSONPath $.data.cumulativeCurrMonth.spotPnlRate, URL https://www.binance.com/bapi/composite/v1/private/bigdata/finance/spot-statistics) and Binance Account Ownership.

Rules for the design:
- The attestation recipient must equal msg.sender.
- The exchange user ID is stored only as a salted keccak256 hash (one exchange account, one wallet).
- Proofs expire after 30 days.
- Do not label tiers as "30-day": the template's label and its request may use different windows. Name them "spot PnL rate as returned by the template".

Stack plan: Hardhat + Solidity 0.8.20+ + OpenZeppelin + TypeScript tests; Vite + React + TypeScript + wagmi/viem frontend; a tiny serverless backend only to sign Primus requests. Sepolia only.

Known: the Primus verifier on Sepolia is 0x3760aB354507a29a9F5c65A66C74353fd86393FA, the npm package is @primuslabs/zktls-contracts, and the call is IPrimusZKTLS(primusAddress).verifyAttestation(Attestation calldata).

## TASKS
Read docs.primuslabs.xyz, the @primuslabs/zktls-contracts repo, and the SDK packages. Then report:

1. Which SDK is right for a browser dApp, and the exact install and init steps.
2. The Attestation struct and how the verified data (the JSON string with spotPnlRate, the request URL, the response resolve entries, the recipient, the timestamp) is laid out, and how to read and parse a field safely in Solidity.
3. How request signing with the App Secret works, and what the backend must return.
4. What verifyAttestation actually checks on-chain (signer and signature only?) versus what OUR contract must additionally check. Our contract must check: the recipient equals msg.sender, the timestamp is recent, the request URL matches the expected Binance endpoint exactly, the response field path matches exactly, and the data has only the expected field. List anything else you recommend.
5. How PnL values are encoded (string decimals, negatives, percent versus ratio) and a safe way to compare against tier thresholds in Solidity without floats.
6. Anything unclear, plus any cost, quota or rate-limit information you can find.

Also say if you cannot open any link.

## OUTPUT
A short written report, a proposed folder structure, a risks list, and the questions you need me to answer. Do not create project files except FRICTION_LOG.md. Do not start Phase 1.
