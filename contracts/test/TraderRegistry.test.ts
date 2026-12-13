import fs from 'node:fs';
import path from 'node:path';
import { expect } from 'chai';
import { ethers } from 'hardhat';
import {
  impersonateAccount,
  setBalance,
  stopImpersonatingAccount,
  time,
} from '@nomicfoundation/hardhat-network-helpers';
import type { HardhatEthersSigner } from '@nomicfoundation/hardhat-ethers/signers';
import type {
  MockGatedConsumer,
  MockPrimusZKTLS,
  TraderRegistry,
} from '../typechain-types';
import type { AttestationStruct } from '../typechain-types/contracts/TraderRegistry';

const BINANCE_EXCHANGE_ID = ethers.keccak256(ethers.toUtf8Bytes('BINANCE'));

const PNL_URL = 'https://www.binance.com/bapi/composite/v1/private/bigdata/finance/spot-statistics';
const PNL_METHOD = 'POST';
const PNL_BODY = '{"recentDays":7}';
const PNL_PARSE_PATH = '$.data.cumulativeCurrMonth.spotPnlRate';
const PNL_ATT_CONDITIONS =
  '[{"op":"REVEAL_STRING","field":"$.data.cumulativeCurrMonth.spotPnlRate","reveal_id":"spotPnlRate"}]';

const OWNERSHIP_URL =
  'https://www.binance.com/bapi/accounts/v1/private/account/get-user-base-info';
const OWNERSHIP_METHOD = 'GET';
const OWNERSHIP_BODY = '';
const OWNERSHIP_PARSE_PATH = '$.data.userId';
const OWNERSHIP_ATT_CONDITIONS =
  '[{"op":"SHA256","field":"$.data.userId","reveal_id":"userId"}]';

const HASH_A = '9e2d061607680d55e0563cacecf5233e1a260c43d24bd9d6088e942a599ad34f';
const HASH_B = '111122223333444455556666777788889999aaaabbbbccccddddeeeeffff0001';

const Tier = {
  None: 0n,
  Bronze: 1n,
  Silver: 2n,
  Gold: 3n,
} as const;

function buildPnlAttestation(
  recipient: string,
  pnlRate: string,
  timestampMs: bigint,
  overrides?: {
    url?: string;
    header?: string;
    method?: string;
    body?: string;
    parsePath?: string;
    attConditions?: string;
    data?: string;
    extraResolve?: boolean;
  }
): AttestationStruct {
  return {
    recipient,
    request: {
      url: overrides?.url ?? PNL_URL,
      header: overrides?.header ?? '',
      method: overrides?.method ?? PNL_METHOD,
      body: overrides?.body ?? PNL_BODY,
    },
    reponseResolve: overrides?.extraResolve
      ? [
          { keyName: 'spotPnlRate', parseType: '', parsePath: PNL_PARSE_PATH },
          { keyName: 'extra', parseType: '', parsePath: '$.data.extra' },
        ]
      : [
          {
            keyName: 'spotPnlRate',
            parseType: '',
            parsePath: overrides?.parsePath ?? PNL_PARSE_PATH,
          },
        ],
    data: overrides?.data ?? JSON.stringify({ spotPnlRate: pnlRate }),
    attConditions: overrides?.attConditions ?? PNL_ATT_CONDITIONS,
    timestamp: timestampMs,
    additionParams: '{"algorithmType":"proxytls"}',
    attestors: [
      {
        attestorAddr: '0x5Ed3176045F68617B0958a61ac1868875C98C14d',
        url: 'https://primuslabs.xyz',
      },
    ],
    signatures: ['0x' + '11'.repeat(65)],
  };
}

function buildOwnershipAttestation(
  recipient: string,
  hashHex: string,
  timestampMs: bigint,
  overrides?: {
    url?: string;
    header?: string;
    method?: string;
    body?: string;
    parsePath?: string;
    attConditions?: string;
    data?: string;
    resolveCount?: number;
  }
): AttestationStruct {
  const resolveCount = overrides?.resolveCount ?? 1;
  const reponseResolve =
    resolveCount === 0
      ? []
      : Array.from({ length: resolveCount }, (_, idx) => ({
          keyName: idx === 0 ? 'userId' : `extra${idx}`,
          parseType: '',
          parsePath: overrides?.parsePath ?? OWNERSHIP_PARSE_PATH,
        }));

  return {
    recipient,
    request: {
      url: overrides?.url ?? OWNERSHIP_URL,
      header: overrides?.header ?? '',
      method: overrides?.method ?? OWNERSHIP_METHOD,
      body: overrides?.body ?? OWNERSHIP_BODY,
    },
    reponseResolve,
    data: overrides?.data ?? JSON.stringify({ 'SHA256($.data.userId)': hashHex }),
    attConditions: overrides?.attConditions ?? OWNERSHIP_ATT_CONDITIONS,
    timestamp: timestampMs,
    additionParams: '{"algorithmType":"proxytls"}',
    attestors: [
      {
        attestorAddr: '0x5Ed3176045F68617B0958a61ac1868875C98C14d',
        url: 'https://primuslabs.xyz',
      },
    ],
    signatures: ['0x' + '22'.repeat(65)],
  };
}

function loadSpikeFixture(filename: string): AttestationStruct {
  const fullPath = path.resolve(__dirname, 'fixtures', filename);
  const raw = fs.readFileSync(fullPath, 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(raw) as AttestationStruct;
}

describe('TraderRegistry', () => {
  let owner: HardhatEthersSigner;
  let alice: HardhatEthersSigner;
  let bob: HardhatEthersSigner;
  let mockVerifier: MockPrimusZKTLS;
  let registry: TraderRegistry;
  let gated: MockGatedConsumer;

  beforeEach(async () => {
    [owner, alice, bob] = await ethers.getSigners();

    const MockFactory = await ethers.getContractFactory('MockPrimusZKTLS');
    mockVerifier = await MockFactory.deploy();

    const RegistryFactory = await ethers.getContractFactory('TraderRegistry');
    registry = await RegistryFactory.deploy(await mockVerifier.getAddress(), owner.address);

    const GatedFactory = await ethers.getContractFactory('MockGatedConsumer');
    gated = await GatedFactory.deploy(await registry.getAddress());
  });

  async function nowMs(offsetSec = 0n): Promise<bigint> {
    const latest = BigInt(await time.latest());
    return (latest + offsetSec) * 1000n;
  }

  describe('Deployment & Initial Configuration', () => {
    it('sets verifier, owner, and Binance exchange spec', async () => {
      expect(await registry.verifier()).to.equal(await mockVerifier.getAddress());
      expect(await registry.owner()).to.equal(owner.address);

      const cfg = await registry.getExchangeConfig(BINANCE_EXCHANGE_ID);
      expect(cfg.enabled).to.equal(true);
      expect(cfg.pnl.url).to.equal(PNL_URL);
      expect(cfg.pnl.method).to.equal(PNL_METHOD);
      expect(cfg.pnl.body).to.equal(PNL_BODY);
      expect(cfg.pnl.parsePath).to.equal(PNL_PARSE_PATH);
      expect(cfg.pnl.dataKey).to.equal('spotPnlRate');
      expect(cfg.pnl.attConditions).to.equal(PNL_ATT_CONDITIONS);

      expect(cfg.ownership.url).to.equal(OWNERSHIP_URL);
      expect(cfg.ownership.method).to.equal(OWNERSHIP_METHOD);
      expect(cfg.ownership.body).to.equal(OWNERSHIP_BODY);
      expect(cfg.ownership.parsePath).to.equal(OWNERSHIP_PARSE_PATH);
      expect(cfg.ownership.dataKey).to.equal('SHA256($.data.userId)');
      expect(cfg.ownership.attConditions).to.equal(OWNERSHIP_ATT_CONDITIONS);
    });

    it('reverts on zero address in constructor', async () => {
      const RegistryFactory = await ethers.getContractFactory('TraderRegistry');
      await expect(
        RegistryFactory.deploy(ethers.ZeroAddress, owner.address)
      ).to.be.revertedWithCustomError(registry, 'ZeroAddress');
      await expect(
        RegistryFactory.deploy(await mockVerifier.getAddress(), ethers.ZeroAddress)
      ).to.be.revertedWithCustomError(registry, 'OwnableInvalidOwner');
    });
  });

  describe('PnL Parsing, Tiers, Privacy & Conditional Badge Minting', () => {
    it('stores record and links accountHash for negative PnL (Tier.None) WITHOUT minting badge', async () => {
      const ts = await nowMs(-30n);
      const pnlAtt = buildPnlAttestation(alice.address, '-0.01180000', ts);
      const ownAtt = buildOwnershipAttestation(alice.address, HASH_A, ts);

      const tx = await registry.connect(alice).verifyAndRegister(BINANCE_EXCHANGE_ID, pnlAtt, ownAtt);
      const receipt = await tx.wait();

      expect(await registry.getTier(alice.address)).to.equal(Tier.None);
      expect(await registry.isVerified(alice.address)).to.equal(false);
      expect(await registry.hasTier(alice.address, Tier.Bronze)).to.equal(false);
      expect(await registry.accountHashOwner(`0x${HASH_A}`)).to.equal(alice.address);

      const rec = await registry.getRecord(alice.address);
      expect(rec.tier).to.equal(Tier.None);
      expect(rec.exchangeId).to.equal(BINANCE_EXCHANGE_ID);
      expect(rec.accountHash).to.equal(`0x${HASH_A}`);
      expect(rec.expiresAt).to.equal(rec.verifiedAt + 30n * 86400n);
      expect(rec.proofTimestamp).to.equal(ts / 1000n);

      // No badge minted for Tier.None
      expect(await registry.balanceOf(alice.address)).to.equal(0n);
      const tokenId = await registry.badgeTokenId(alice.address);
      await expect(registry.ownerOf(tokenId)).to.be.revertedWithCustomError(
        registry,
        'ERC721NonexistentToken'
      );

      // Exact PnL must not appear in emitted logs
      const rawLogData = JSON.stringify(receipt?.logs.map((l) => l.data) ?? []);
      expect(rawLogData).to.not.include('-0.01180000');
    });

    it('upgrades a Tier.None wallet to a soulbound badge when later renewed at Bronze+', async () => {
      const ts1 = await nowMs(-60n);
      await registry
        .connect(alice)
        .verifyAndRegister(
          BINANCE_EXCHANGE_ID,
          buildPnlAttestation(alice.address, '-0.01180000', ts1),
          buildOwnershipAttestation(alice.address, HASH_A, ts1)
        );
      expect(await registry.balanceOf(alice.address)).to.equal(0n);

      await time.increase(60);
      const ts2 = await nowMs(-10n);
      await registry
        .connect(alice)
        .verifyAndRegister(
          BINANCE_EXCHANGE_ID,
          buildPnlAttestation(alice.address, '0.06250000', ts2),
          buildOwnershipAttestation(alice.address, HASH_A, ts2)
        );

      expect(await registry.getTier(alice.address)).to.equal(Tier.Silver);
      expect(await registry.isVerified(alice.address)).to.equal(true);
      expect(await registry.balanceOf(alice.address)).to.equal(1n);
      const tokenId = await registry.badgeTokenId(alice.address);
      expect(await registry.ownerOf(tokenId)).to.equal(alice.address);

      // Subsequent renewal updates tier without minting a duplicate NFT
      await time.increase(60);
      const ts3 = await nowMs(-5n);
      await registry
        .connect(alice)
        .verifyAndRegister(
          BINANCE_EXCHANGE_ID,
          buildPnlAttestation(alice.address, '0.15000000', ts3),
          buildOwnershipAttestation(alice.address, HASH_A, ts3)
        );
      expect(await registry.getTier(alice.address)).to.equal(Tier.Gold);
      expect(await registry.balanceOf(alice.address)).to.equal(1n);
    });

    it('treats zero and negative zero PnL as Tier.None without minting a badge', async () => {
      const tsA = await nowMs(-20n);
      await registry
        .connect(alice)
        .verifyAndRegister(
          BINANCE_EXCHANGE_ID,
          buildPnlAttestation(alice.address, '0.00000000', tsA),
          buildOwnershipAttestation(alice.address, HASH_A, tsA)
        );
      expect(await registry.getTier(alice.address)).to.equal(Tier.None);
      expect(await registry.balanceOf(alice.address)).to.equal(0n);

      const tsB = await nowMs(-15n);
      await registry
        .connect(bob)
        .verifyAndRegister(
          BINANCE_EXCHANGE_ID,
          buildPnlAttestation(bob.address, '-0', tsB),
          buildOwnershipAttestation(bob.address, HASH_B, tsB)
        );
      expect(await registry.getTier(bob.address)).to.equal(Tier.None);
      expect(await registry.balanceOf(bob.address)).to.equal(0n);
    });

    it('classifies positive Bronze, Silver, and Gold boundary values accurately', async () => {
      const cases: Array<{ pnl: string; expectedTier: bigint }> = [
        { pnl: '0.00000001', expectedTier: Tier.Bronze },
        { pnl: '0.04999999', expectedTier: Tier.Bronze },
        { pnl: '0.05', expectedTier: Tier.Silver },
        { pnl: '0.14999999', expectedTier: Tier.Silver },
        { pnl: '0.15000000', expectedTier: Tier.Gold },
        { pnl: '1.250000009', expectedTier: Tier.Gold },
      ];

      for (let i = 0; i < cases.length; i++) {
        await time.increase(5);
        const ts = await nowMs(-2n);
        await registry
          .connect(alice)
          .verifyAndRegister(
            BINANCE_EXCHANGE_ID,
            buildPnlAttestation(alice.address, cases[i].pnl, ts),
            buildOwnershipAttestation(alice.address, HASH_A, ts)
          );
        expect(await registry.getTier(alice.address)).to.equal(
          cases[i].expectedTier,
          `failed for pnl=${cases[i].pnl}`
        );
      }

      const tokenId = await registry.badgeTokenId(alice.address);
      const uri = await registry.tokenURI(tokenId);
      expect(uri.startsWith('data:application/json;base64,')).to.equal(true);
      const decoded = JSON.parse(
        Buffer.from(uri.replace('data:application/json;base64,', ''), 'base64').toString('utf8')
      );
      expect(decoded.attributes[0]).to.deep.equal({ trait_type: 'Tier', value: 'Gold' });
      expect(JSON.stringify(decoded)).to.not.include('1.25');
    });

    it('parses JSON robustly when another key contains a decoy value string', async () => {
      const ts = await nowMs(-10n);
      const sneakyData = JSON.stringify({
        note: '"spotPnlRate":"9.99"',
        spotPnlRate: '0.05000000',
      });
      await registry
        .connect(alice)
        .verifyAndRegister(
          BINANCE_EXCHANGE_ID,
          buildPnlAttestation(alice.address, '0.05000000', ts, { data: sneakyData }),
          buildOwnershipAttestation(alice.address, HASH_A, ts)
        );
      expect(await registry.getTier(alice.address)).to.equal(Tier.Silver);
    });
  });

  describe('Security Checks (Recipient, URL, Method, Body, ParsePath, attConditions)', () => {
    it('reverts if PnL or Ownership recipient != msg.sender', async () => {
      const ts = await nowMs(-10n);
      await expect(
        registry
          .connect(alice)
          .verifyAndRegister(
            BINANCE_EXCHANGE_ID,
            buildPnlAttestation(bob.address, '0.10', ts),
            buildOwnershipAttestation(alice.address, HASH_A, ts)
          )
      ).to.be.revertedWithCustomError(registry, 'InvalidRecipient');

      await expect(
        registry
          .connect(alice)
          .verifyAndRegister(
            BINANCE_EXCHANGE_ID,
            buildPnlAttestation(alice.address, '0.10', ts),
            buildOwnershipAttestation(bob.address, HASH_A, ts)
          )
      ).to.be.revertedWithCustomError(registry, 'InvalidRecipient');
    });

    it('reverts on wrong URL, wrong method, wrong body, wrong parsePath, or wrong attConditions', async () => {
      const ts = await nowMs(-10n);

      await expect(
        registry
          .connect(alice)
          .verifyAndRegister(
            BINANCE_EXCHANGE_ID,
            buildPnlAttestation(alice.address, '0.10', ts, { url: 'https://evil.example/pnl' }),
            buildOwnershipAttestation(alice.address, HASH_A, ts)
          )
      ).to.be.revertedWithCustomError(registry, 'InvalidRequestUrl');

      await expect(
        registry
          .connect(alice)
          .verifyAndRegister(
            BINANCE_EXCHANGE_ID,
            buildPnlAttestation(alice.address, '0.10', ts, { method: 'GET' }),
            buildOwnershipAttestation(alice.address, HASH_A, ts)
          )
      ).to.be.revertedWithCustomError(registry, 'InvalidRequestMethod');

      await expect(
        registry
          .connect(alice)
          .verifyAndRegister(
            BINANCE_EXCHANGE_ID,
            buildPnlAttestation(alice.address, '0.10', ts, { body: '{"recentDays":30}' }),
            buildOwnershipAttestation(alice.address, HASH_A, ts)
          )
      ).to.be.revertedWithCustomError(registry, 'InvalidRequestBody');

      await expect(
        registry
          .connect(alice)
          .verifyAndRegister(
            BINANCE_EXCHANGE_ID,
            buildPnlAttestation(alice.address, '0.10', ts),
            buildOwnershipAttestation(alice.address, HASH_A, ts, { body: 'unexpected' })
          )
      ).to.be.revertedWithCustomError(registry, 'InvalidRequestBody');

      await expect(
        registry
          .connect(alice)
          .verifyAndRegister(
            BINANCE_EXCHANGE_ID,
            buildPnlAttestation(alice.address, '0.10', ts, { parsePath: '$.data.other' }),
            buildOwnershipAttestation(alice.address, HASH_A, ts)
          )
      ).to.be.revertedWithCustomError(registry, 'InvalidResponseResolve');

      await expect(
        registry
          .connect(alice)
          .verifyAndRegister(
            BINANCE_EXCHANGE_ID,
            buildPnlAttestation(alice.address, '0.10', ts, { extraResolve: true }),
            buildOwnershipAttestation(alice.address, HASH_A, ts)
          )
      ).to.be.revertedWithCustomError(registry, 'InvalidResponseResolve');

      await expect(
        registry
          .connect(alice)
          .verifyAndRegister(
            BINANCE_EXCHANGE_ID,
            buildPnlAttestation(alice.address, '0.10', ts),
            buildOwnershipAttestation(alice.address, HASH_A, ts, {
              attConditions: '[{"op":"REVEAL_STRING","field":"$.data.userId","reveal_id":"userId"}]',
            })
          )
      ).to.be.revertedWithCustomError(registry, 'InvalidAttConditions');
    });

    it('rejects a non-empty request.header on either PnL or Ownership proof', async () => {
      const ts = await nowMs(-10n);

      await expect(
        registry
          .connect(alice)
          .verifyAndRegister(
            BINANCE_EXCHANGE_ID,
            buildPnlAttestation(alice.address, '0.10', ts, { header: '{"X-Test":"1"}' }),
            buildOwnershipAttestation(alice.address, HASH_A, ts)
          )
      ).to.be.revertedWithCustomError(registry, 'InvalidRequestHeader');

      await expect(
        registry
          .connect(alice)
          .verifyAndRegister(
            BINANCE_EXCHANGE_ID,
            buildPnlAttestation(alice.address, '0.10', ts),
            buildOwnershipAttestation(alice.address, HASH_A, ts, { header: '{"X-Test":"1"}' })
          )
      ).to.be.revertedWithCustomError(registry, 'InvalidRequestHeader');
    });

    it('reverts when verifier fails and rejects malformed decimal or hash values', async () => {
      const ts = await nowMs(-10n);
      await mockVerifier.setShouldRevert(true);
      await expect(
        registry
          .connect(alice)
          .verifyAndRegister(
            BINANCE_EXCHANGE_ID,
            buildPnlAttestation(alice.address, '0.10', ts),
            buildOwnershipAttestation(alice.address, HASH_A, ts)
          )
      ).to.be.revertedWith('MockPrimusZKTLS: invalid signature');

      await mockVerifier.setShouldRevert(false);
      await expect(
        registry
          .connect(alice)
          .verifyAndRegister(
            BINANCE_EXCHANGE_ID,
            buildPnlAttestation(alice.address, '.10', ts),
            buildOwnershipAttestation(alice.address, HASH_A, ts)
          )
      ).to.be.reverted;

      await expect(
        registry
          .connect(alice)
          .verifyAndRegister(
            BINANCE_EXCHANGE_ID,
            buildPnlAttestation(alice.address, '0.10', ts),
            buildOwnershipAttestation(alice.address, '0x' + HASH_A.slice(2), ts)
          )
      ).to.be.reverted;
    });
  });

  describe('Freshness, Replay & Account Hash Uniqueness', () => {
    it('rejects stale proofs (>15m), future proofs, and mismatched pair windows (>10m)', async () => {
      const staleTs = await nowMs(-(15n * 60n + 10n));
      const freshTs = await nowMs(-10n);

      await expect(
        registry
          .connect(alice)
          .verifyAndRegister(
            BINANCE_EXCHANGE_ID,
            buildPnlAttestation(alice.address, '0.10', staleTs),
            buildOwnershipAttestation(alice.address, HASH_A, freshTs)
          )
      ).to.be.revertedWithCustomError(registry, 'StaleProof');

      const futureTs = await nowMs(120n);
      await expect(
        registry
          .connect(alice)
          .verifyAndRegister(
            BINANCE_EXCHANGE_ID,
            buildPnlAttestation(alice.address, '0.10', freshTs),
            buildOwnershipAttestation(alice.address, HASH_A, futureTs)
          )
      ).to.be.revertedWithCustomError(registry, 'ProofFromFuture');

      // Both within 15m age limit, but 11m apart (>10m maxPairWindow)
      const ts12mOld = await nowMs(-(12n * 60n));
      const ts10sOld = await nowMs(-10n);
      await expect(
        registry
          .connect(alice)
          .verifyAndRegister(
            BINANCE_EXCHANGE_ID,
            buildPnlAttestation(alice.address, '0.10', ts12mOld),
            buildOwnershipAttestation(alice.address, HASH_A, ts10sOld)
          )
      ).to.be.revertedWithCustomError(registry, 'ProofPairWindowExceeded');
    });

    it('rejects replayed PnL or Ownership proof digests', async () => {
      const ts = await nowMs(-20n);
      const pnlAtt = buildPnlAttestation(alice.address, '0.10', ts);
      const ownAtt = buildOwnershipAttestation(alice.address, HASH_A, ts);

      await registry.connect(alice).verifyAndRegister(BINANCE_EXCHANGE_ID, pnlAtt, ownAtt);

      await time.increase(5);
      const tsNew = await nowMs(-5n);

      await expect(
        registry
          .connect(alice)
          .verifyAndRegister(
            BINANCE_EXCHANGE_ID,
            pnlAtt,
            buildOwnershipAttestation(alice.address, HASH_A, tsNew)
          )
      ).to.be.revertedWithCustomError(registry, 'ProofAlreadyUsed');

      await expect(
        registry
          .connect(alice)
          .verifyAndRegister(
            BINANCE_EXCHANGE_ID,
            buildPnlAttestation(alice.address, '0.20', tsNew),
            ownAtt
          )
      ).to.be.revertedWithCustomError(registry, 'ProofAlreadyUsed');
    });

    it('prevents another wallet from reusing an already-linked Binance account hash (even from Tier.None)', async () => {
      const ts1 = await nowMs(-20n);
      await registry
        .connect(alice)
        .verifyAndRegister(
          BINANCE_EXCHANGE_ID,
          buildPnlAttestation(alice.address, '-0.05', ts1),
          buildOwnershipAttestation(alice.address, HASH_A, ts1)
        );
      expect(await registry.getTier(alice.address)).to.equal(Tier.None);

      const ts2 = await nowMs(-10n);
      await expect(
        registry
          .connect(bob)
          .verifyAndRegister(
            BINANCE_EXCHANGE_ID,
            buildPnlAttestation(bob.address, '0.20', ts2),
            buildOwnershipAttestation(bob.address, HASH_A, ts2)
          )
      ).to.be.revertedWithCustomError(registry, 'AccountHashAlreadyLinked');
    });
  });

  describe('Expiry, TraderGated & Soulbound Enforcement', () => {
    it('expires after 30 days and enforces TraderGated.onlyTier', async () => {
      const ts = await nowMs(-10n);
      await registry
        .connect(alice)
        .verifyAndRegister(
          BINANCE_EXCHANGE_ID,
          buildPnlAttestation(alice.address, '0.075', ts),
          buildOwnershipAttestation(alice.address, HASH_A, ts)
        );

      expect(await registry.getTier(alice.address)).to.equal(Tier.Silver);
      await gated.connect(alice).bronzeAction();
      await gated.connect(alice).silverAction();
      expect(await gated.silverCalls()).to.equal(1n);

      await expect(gated.connect(alice).goldAction()).to.be.revertedWithCustomError(
        gated,
        'InsufficientTraderTier'
      );

      await time.increase(30n * 86400n);

      expect(await registry.getTier(alice.address)).to.equal(Tier.None);
      expect(await registry.isVerified(alice.address)).to.equal(false);
      await expect(gated.connect(alice).bronzeAction()).to.be.revertedWithCustomError(
        gated,
        'InsufficientTraderTier'
      );

      const tokenId = await registry.badgeTokenId(alice.address);
      const uri = await registry.tokenURI(tokenId);
      const decoded = JSON.parse(
        Buffer.from(uri.replace('data:application/json;base64,', ''), 'base64').toString('utf8')
      );
      expect(decoded.attributes[0]).to.deep.equal({ trait_type: 'Tier', value: 'None' });
      expect(decoded.attributes[1]).to.deep.equal({ trait_type: 'Status', value: 'Expired' });
    });

    it('reverts on transferFrom, safeTransferFrom, approve, and setApprovalForAll', async () => {
      const ts = await nowMs(-10n);
      await registry
        .connect(alice)
        .verifyAndRegister(
          BINANCE_EXCHANGE_ID,
          buildPnlAttestation(alice.address, '0.20', ts),
          buildOwnershipAttestation(alice.address, HASH_A, ts)
        );
      const tokenId = await registry.badgeTokenId(alice.address);

      await expect(
        registry.connect(alice).transferFrom(alice.address, bob.address, tokenId)
      ).to.be.revertedWithCustomError(registry, 'SoulboundNonTransferable');

      await expect(
        registry
          .connect(alice)
          ['safeTransferFrom(address,address,uint256)'](alice.address, bob.address, tokenId)
      ).to.be.revertedWithCustomError(registry, 'SoulboundNonTransferable');

      await expect(
        registry.connect(alice).approve(bob.address, tokenId)
      ).to.be.revertedWithCustomError(registry, 'SoulboundNonTransferable');

      await expect(
        registry.connect(alice).setApprovalForAll(bob.address, true)
      ).to.be.revertedWithCustomError(registry, 'SoulboundNonTransferable');
    });
  });

  describe('Owner-Only Admin Functions', () => {
    it('restricts setVerifier, setExchangeConfig, setTierThresholds, and setTimingConfig to owner', async () => {
      const rawCfg = await registry.getExchangeConfig(BINANCE_EXCHANGE_ID);
      const plainCfg = {
        enabled: rawCfg.enabled,
        pnl: {
          url: rawCfg.pnl.url,
          method: rawCfg.pnl.method,
          body: rawCfg.pnl.body,
          parsePath: rawCfg.pnl.parsePath,
          dataKey: rawCfg.pnl.dataKey,
          attConditions: rawCfg.pnl.attConditions,
        },
        ownership: {
          url: rawCfg.ownership.url,
          method: rawCfg.ownership.method,
          body: rawCfg.ownership.body,
          parsePath: rawCfg.ownership.parsePath,
          dataKey: rawCfg.ownership.dataKey,
          attConditions: rawCfg.ownership.attConditions,
        },
      };

      await expect(
        registry.connect(alice).setVerifier(bob.address)
      ).to.be.revertedWithCustomError(registry, 'OwnableUnauthorizedAccount');

      await expect(
        registry.connect(alice).setExchangeConfig(BINANCE_EXCHANGE_ID, plainCfg)
      ).to.be.revertedWithCustomError(registry, 'OwnableUnauthorizedAccount');

      await expect(
        registry.connect(alice).setTierThresholds(0, 10_000_000, 20_000_000)
      ).to.be.revertedWithCustomError(registry, 'OwnableUnauthorizedAccount');

      await expect(
        registry.connect(alice).setTimingConfig(600, 300, 7 * 86400)
      ).to.be.revertedWithCustomError(registry, 'OwnableUnauthorizedAccount');

      // Owner updates work and take effect
      const MockFactory = await ethers.getContractFactory('MockPrimusZKTLS');
      const newVerifier = await MockFactory.deploy();
      await registry.connect(owner).setVerifier(await newVerifier.getAddress());
      expect(await registry.verifier()).to.equal(await newVerifier.getAddress());

      await registry.connect(owner).setTierThresholds(0, 1_000_000, 2_000_000);
      const ts = await nowMs(-10n);
      await registry
        .connect(alice)
        .verifyAndRegister(
          BINANCE_EXCHANGE_ID,
          buildPnlAttestation(alice.address, '0.02000000', ts),
          buildOwnershipAttestation(alice.address, HASH_A, ts)
        );
      expect(await registry.getTier(alice.address)).to.equal(Tier.Gold);
    });
  });

  describe('Real Primus Spike Fixtures (pnl-attestation.json & ownership-attestation.json)', () => {
    async function verifyRealFixturesOn(targetRegistry: TraderRegistry) {
      const realPnl = loadSpikeFixture('pnl-attestation.json');
      const realOwn = loadSpikeFixture('ownership-attestation.json');

      const pnlSec = BigInt(realPnl.timestamp) / 1000n;
      const ownSec = BigInt(realOwn.timestamp) / 1000n;
      const minTs = pnlSec < ownSec ? pnlSec : ownSec;
      const maxTs = pnlSec > ownSec ? pnlSec : ownSec;

      const latest = BigInt(await time.latest());
      const requiredMaxAge = (latest > minTs ? latest - minTs : 0n) + 600n;
      const requiredPairWindow = maxTs - minTs + 60n;

      await targetRegistry
        .connect(owner)
        .setTimingConfig(requiredMaxAge, requiredPairWindow, 30n * 86400n);

      const fixtureRecipient = await ethers.resolveAddress(realPnl.recipient);
      await impersonateAccount(fixtureRecipient);
      await setBalance(fixtureRecipient, ethers.parseEther('1'));
      const fixtureSigner = await ethers.getSigner(fixtureRecipient);

      try {
        await targetRegistry
          .connect(fixtureSigner)
          .verifyAndRegister(BINANCE_EXCHANGE_ID, realPnl, realOwn);
      } finally {
        await stopImpersonatingAccount(fixtureRecipient);
      }

      // pnl-attestation.json has spotPnlRate="-0.01180000" -> Tier.None (record + hash stored, no badge)
      expect(await targetRegistry.getTier(fixtureRecipient)).to.equal(Tier.None);
      expect(await targetRegistry.balanceOf(fixtureRecipient)).to.equal(0n);

      const rec = await targetRegistry.getRecord(fixtureRecipient);
      expect(rec.exchangeId).to.equal(BINANCE_EXCHANGE_ID);
      expect(rec.accountHash).to.equal(
        '0x9e2d061607680d55e0563cacecf5233e1a260c43d24bd9d6088e942a599ad34f'
      );
      expect(await targetRegistry.accountHashOwner(rec.accountHash)).to.equal(fixtureRecipient);
    }

    it('accepts untouched real Primus Binance proofs with MockPrimusZKTLS', async () => {
      await verifyRealFixturesOn(registry);
    });

    it('accepts untouched real Primus Binance proofs with real PrimusZKTLS ECDSA verification', async () => {
      const PrimusFactory = await ethers.getContractFactory('PrimusZKTLS');
      const realPrimus = await PrimusFactory.deploy();
      await realPrimus.initialize(owner.address);
      await realPrimus.setAttestor({
        attestorAddr: '0x5Ed3176045F68617B0958a61ac1868875C98C14d',
        url: 'https://primuslabs.xyz/',
      });
      await registry.connect(owner).setVerifier(await realPrimus.getAddress());

      await verifyRealFixturesOn(registry);
    });
  });
});
