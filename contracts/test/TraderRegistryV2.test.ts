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
  TraderRegistryV2,
} from '../typechain-types';
import type { AttestationStruct } from '../typechain-types/contracts/TraderRegistryV2';

const BINANCE_EXCHANGE_ID = ethers.keccak256(ethers.toUtf8Bytes('BINANCE'));

const PNL_URL = 'https://www.binance.com/bapi/composite/v1/private/bigdata/finance/spot-statistics';
const PNL_METHOD = 'POST';
const PNL_BODY = '{"recentDays":7}';
const PNL_PARSE_PATH = '$.data.cumulativeCurrMonth.spotPnlRate';

const KYC_URL = 'https://www.binance.com/bapi/kyc/v2/private/certificate/user-kyc/current-kyc-status';
const KYC_METHOD = 'POST';
const KYC_BODY = '{}';
const KYC_ATT_CONDITIONS =
  '[{"op":"REVEAL_STRING","field":"$.data.kycStatus","reveal_id":"kycStatus"},{"op":"SHA256","field":"$.data.userId","reveal_id":"userId"},{"op":"REVEAL_STRING","field":"$.data.passKycLevel","reveal_id":"passKycLevel"}]';

const HASH_A = '9e2d061607680d55e0563cacecf5233e1a260c43d24bd9d6088e942a599ad34f';
const HASH_B = '111122223333444455556666777788889999aaaabbbbccccddddeeeeffff0001';

const Tier = {
  None: 0n,
  Bronze: 1n,
  Silver: 2n,
  Gold: 3n,
} as const;

function buildExpectedThresholdConditions(thresholdValue: string): string {
  return JSON.stringify([
    {
      op: '>',
      field: PNL_PARSE_PATH,
      value: thresholdValue,
      reveal_id: null,
    },
  ]);
}

function buildThresholdAttestation(
  recipient: string,
  thresholdValue: string,
  timestampMs: bigint,
  overrides?: {
    url?: string;
    header?: string;
    method?: string;
    body?: string;
    keyName?: string;
    parsePath?: string;
    data?: string;
    attConditions?: string;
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
          { keyName: '', parseType: '', parsePath: PNL_PARSE_PATH },
          { keyName: 'extra', parseType: '', parsePath: '$.data.extra' },
        ]
      : [
          {
            keyName: overrides?.keyName ?? '',
            parseType: '',
            parsePath: overrides?.parsePath ?? PNL_PARSE_PATH,
          },
        ],
    data: overrides?.data ?? '{}',
    attConditions: overrides?.attConditions ?? buildExpectedThresholdConditions(thresholdValue),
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

function buildKycAttestation(
  recipient: string,
  hashHex: string,
  timestampMs: bigint,
  overrides?: {
    url?: string;
    header?: string;
    method?: string;
    body?: string;
    kycStatus?: string;
    kycLevel?: string;
    attConditions?: string;
    data?: string;
    resolveCount?: number;
    firstKeyName?: string;
  }
): AttestationStruct {
  const resolveList = [
    {
      keyName: overrides?.firstKeyName ?? 'kycStatus',
      parseType: '',
      parsePath: '$.data.kycStatus',
    },
    { keyName: 'userId', parseType: '', parsePath: '$.data.userId' },
    { keyName: 'passKycLevel', parseType: '', parsePath: '$.data.passKycLevel' },
  ];
  const reponseResolve =
    overrides?.resolveCount !== undefined ? resolveList.slice(0, overrides.resolveCount) : resolveList;

  return {
    recipient,
    request: {
      url: overrides?.url ?? KYC_URL,
      header: overrides?.header ?? '',
      method: overrides?.method ?? KYC_METHOD,
      body: overrides?.body ?? KYC_BODY,
    },
    reponseResolve,
    data:
      overrides?.data ??
      JSON.stringify({
        kycStatus: overrides?.kycStatus ?? '1',
        passKycLevel: overrides?.kycLevel ?? 'INTERMEDIATE',
        'SHA256($.data.userId)': hashHex,
      }),
    attConditions: overrides?.attConditions ?? KYC_ATT_CONDITIONS,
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

function loadFixture(filename: string): AttestationStruct {
  const fullPath = path.resolve(__dirname, 'fixtures', filename);
  const raw = fs.readFileSync(fullPath, 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(raw) as AttestationStruct;
}

describe('TraderRegistryV2', () => {
  let owner: HardhatEthersSigner;
  let alice: HardhatEthersSigner;
  let bob: HardhatEthersSigner;
  let mockVerifier: MockPrimusZKTLS;
  let registry: TraderRegistryV2;
  let gated: MockGatedConsumer;

  beforeEach(async () => {
    [owner, alice, bob] = await ethers.getSigners();

    const MockFactory = await ethers.getContractFactory('MockPrimusZKTLS');
    mockVerifier = await MockFactory.deploy();

    const RegistryFactory = await ethers.getContractFactory('TraderRegistryV2');
    registry = await RegistryFactory.deploy(await mockVerifier.getAddress(), owner.address);

    const GatedFactory = await ethers.getContractFactory('MockGatedConsumer');
    gated = await GatedFactory.deploy(await registry.getAddress());
  });

  async function nowMs(offsetSec = 0n): Promise<bigint> {
    const latest = BigInt(await time.latest());
    return (latest + offsetSec) * 1000n;
  }

  describe('Deployment & Initial Configuration', () => {
    it('sets verifier, owner, default thresholds, and Binance V2 config', async () => {
      expect(await registry.verifier()).to.equal(await mockVerifier.getAddress());
      expect(await registry.owner()).to.equal(owner.address);

      const [bronze, silver, gold] = await registry.getTierThresholds();
      expect(bronze).to.equal('0');
      expect(silver).to.equal('0.05');
      expect(gold).to.equal('0.15');

      const cfg = await registry.getExchangeConfig(BINANCE_EXCHANGE_ID);
      expect(cfg.enabled).to.equal(true);
      expect(cfg.pnl.url).to.equal(PNL_URL);
      expect(cfg.pnl.method).to.equal(PNL_METHOD);
      expect(cfg.pnl.body).to.equal(PNL_BODY);
      expect(cfg.pnl.parsePath).to.equal(PNL_PARSE_PATH);

      expect(cfg.kyc.url).to.equal(KYC_URL);
      expect(cfg.kyc.method).to.equal(KYC_METHOD);
      expect(cfg.kyc.body).to.equal(KYC_BODY);
      expect(cfg.kyc.attConditions).to.equal(KYC_ATT_CONDITIONS);
      expect(cfg.kyc.expectedPassingStatus).to.equal('1');
    });

    it('reverts on zero address in constructor', async () => {
      const RegistryFactory = await ethers.getContractFactory('TraderRegistryV2');
      await expect(
        RegistryFactory.deploy(ethers.ZeroAddress, owner.address)
      ).to.be.revertedWithCustomError(registry, 'ZeroAddress');
      await expect(
        RegistryFactory.deploy(await mockVerifier.getAddress(), ethers.ZeroAddress)
      ).to.be.revertedWithCustomError(registry, 'OwnableInvalidOwner');
    });
  });

  describe('Bronze/Silver/Gold Threshold Proofs, KYC Storage & Badge Minting', () => {
    it('verifies Bronze, Silver, and Gold threshold + KYC proofs and mints one soulbound badge', async () => {
      const tiers: Array<{ tier: bigint; threshold: string; tierName: string }> = [
        { tier: Tier.Bronze, threshold: '0', tierName: 'Bronze' },
        { tier: Tier.Silver, threshold: '0.05', tierName: 'Silver' },
        { tier: Tier.Gold, threshold: '0.15', tierName: 'Gold' },
      ];

      for (const item of tiers) {
        await time.increase(5);
        const ts = await nowMs(-3n);
        await registry
          .connect(alice)
          .verifyAndRegister(
            BINANCE_EXCHANGE_ID,
            item.tier,
            buildThresholdAttestation(alice.address, item.threshold, ts),
            buildKycAttestation(alice.address, HASH_A, ts)
          );

        expect(await registry.getTier(alice.address)).to.equal(item.tier);
        expect(await registry.isVerified(alice.address)).to.equal(true);
        expect(await registry.balanceOf(alice.address)).to.equal(1n);

        const recV2 = await registry.getRecordV2(alice.address);
        expect(recV2.tier).to.equal(item.tier);
        expect(recV2.kycPassed).to.equal(true);
        expect(recV2.kycLevel).to.equal('INTERMEDIATE');
        expect(recV2.accountHash).to.equal(`0x${HASH_A}`);
        expect(recV2.expiresAt).to.equal(recV2.verifiedAt + 30n * 86400n);

        const tokenId = await registry.badgeTokenId(alice.address);
        const uri = await registry.tokenURI(tokenId);
        const decoded = JSON.parse(
          Buffer.from(uri.replace('data:application/json;base64,', ''), 'base64').toString('utf8')
        );
        expect(decoded.attributes[0]).to.deep.equal({ trait_type: 'Tier', value: item.tierName });
        expect(decoded.attributes[2]).to.deep.equal({
          trait_type: 'KYC Level',
          value: 'INTERMEDIATE',
        });
      }
    });

    it('rejects Tier.None in verifyAndRegister', async () => {
      const ts = await nowMs(-10n);
      await expect(
        registry
          .connect(alice)
          .verifyAndRegister(
            BINANCE_EXCHANGE_ID,
            Tier.None,
            buildThresholdAttestation(alice.address, '0', ts),
            buildKycAttestation(alice.address, HASH_A, ts)
          )
      ).to.be.revertedWithCustomError(registry, 'InvalidClaimedTier');
    });
  });

  describe('registerKycOnly ("None" Path) & Replacing Active Records', () => {
    it('registers Tier.None with KYC only without minting a badge, then upgrades on Bronze+', async () => {
      const ts1 = await nowMs(-20n);
      await registry
        .connect(alice)
        .registerKycOnly(BINANCE_EXCHANGE_ID, buildKycAttestation(alice.address, HASH_A, ts1));

      expect(await registry.getTier(alice.address)).to.equal(Tier.None);
      expect(await registry.isVerified(alice.address)).to.equal(false);
      expect(await registry.balanceOf(alice.address)).to.equal(0n);
      expect(await registry.accountHashOwner(`0x${HASH_A}`)).to.equal(alice.address);

      const recV2 = await registry.getRecordV2(alice.address);
      expect(recV2.tier).to.equal(Tier.None);
      expect(recV2.kycPassed).to.equal(true);
      expect(recV2.kycLevel).to.equal('INTERMEDIATE');

      await time.increase(10);
      const ts2 = await nowMs(-5n);
      await registry
        .connect(alice)
        .verifyAndRegister(
          BINANCE_EXCHANGE_ID,
          Tier.Silver,
          buildThresholdAttestation(alice.address, '0.05', ts2),
          buildKycAttestation(alice.address, HASH_A, ts2)
        );

      expect(await registry.getTier(alice.address)).to.equal(Tier.Silver);
      expect(await registry.balanceOf(alice.address)).to.equal(1n);
    });

    it('replaces an active Gold record with Tier.None when registerKycOnly is called', async () => {
      const ts1 = await nowMs(-20n);
      await registry
        .connect(alice)
        .verifyAndRegister(
          BINANCE_EXCHANGE_ID,
          Tier.Gold,
          buildThresholdAttestation(alice.address, '0.15', ts1),
          buildKycAttestation(alice.address, HASH_A, ts1)
        );

      expect(await registry.getTier(alice.address)).to.equal(Tier.Gold);
      await gated.connect(alice).goldAction();

      await time.increase(10);
      const ts2 = await nowMs(-5n);
      await registry
        .connect(alice)
        .registerKycOnly(
          BINANCE_EXCHANGE_ID,
          buildKycAttestation(alice.address, HASH_A, ts2, { kycLevel: 'BASIC' })
        );

      expect(await registry.getTier(alice.address)).to.equal(Tier.None);
      expect(await registry.isVerified(alice.address)).to.equal(false);
      expect(await registry.hasTier(alice.address, Tier.Bronze)).to.equal(false);
      await expect(gated.connect(alice).bronzeAction()).to.be.revertedWithCustomError(
        gated,
        'InsufficientTraderTier'
      );

      const recV2 = await registry.getRecordV2(alice.address);
      expect(recV2.tier).to.equal(Tier.None);
      expect(recV2.kycLevel).to.equal('BASIC');
    });
  });

  describe('Security & Validation Checks (Threshold & KYC)', () => {
    it('reverts on wrong recipient, URL, header, method, body, keyName, data != {}, or attConditions', async () => {
      const ts = await nowMs(-10n);

      await expect(
        registry
          .connect(alice)
          .verifyAndRegister(
            BINANCE_EXCHANGE_ID,
            Tier.Bronze,
            buildThresholdAttestation(bob.address, '0', ts),
            buildKycAttestation(alice.address, HASH_A, ts)
          )
      ).to.be.revertedWithCustomError(registry, 'InvalidRecipient');

      await expect(
        registry
          .connect(alice)
          .verifyAndRegister(
            BINANCE_EXCHANGE_ID,
            Tier.Bronze,
            buildThresholdAttestation(alice.address, '0', ts, { header: '{"X":1}' }),
            buildKycAttestation(alice.address, HASH_A, ts)
          )
      ).to.be.revertedWithCustomError(registry, 'InvalidRequestHeader');

      await expect(
        registry
          .connect(alice)
          .verifyAndRegister(
            BINANCE_EXCHANGE_ID,
            Tier.Bronze,
            buildThresholdAttestation(alice.address, '0', ts, { keyName: 'spotPnlRate' }),
            buildKycAttestation(alice.address, HASH_A, ts)
          )
      ).to.be.revertedWithCustomError(registry, 'InvalidResponseResolve');

      await expect(
        registry
          .connect(alice)
          .verifyAndRegister(
            BINANCE_EXCHANGE_ID,
            Tier.Bronze,
            buildThresholdAttestation(alice.address, '0', ts, { data: '{"spotPnlRate":"0.1"}' }),
            buildKycAttestation(alice.address, HASH_A, ts)
          )
      ).to.be.revertedWithCustomError(registry, 'InvalidProofData');

      // Threshold value must match claimedTier (sending "0" when claiming Silver reverts)
      await expect(
        registry
          .connect(alice)
          .verifyAndRegister(
            BINANCE_EXCHANGE_ID,
            Tier.Silver,
            buildThresholdAttestation(alice.address, '0', ts),
            buildKycAttestation(alice.address, HASH_A, ts)
          )
      ).to.be.revertedWithCustomError(registry, 'InvalidAttConditions');

      // KYC checks: wrong body, wrong resolve, wrong attConditions
      await expect(
        registry
          .connect(alice)
          .registerKycOnly(
            BINANCE_EXCHANGE_ID,
            buildKycAttestation(alice.address, HASH_A, ts, { body: '' })
          )
      ).to.be.revertedWithCustomError(registry, 'InvalidRequestBody');

      await expect(
        registry
          .connect(alice)
          .registerKycOnly(
            BINANCE_EXCHANGE_ID,
            buildKycAttestation(alice.address, HASH_A, ts, { resolveCount: 2 })
          )
      ).to.be.revertedWithCustomError(registry, 'InvalidResponseResolve');

      await expect(
        registry
          .connect(alice)
          .registerKycOnly(
            BINANCE_EXCHANGE_ID,
            buildKycAttestation(alice.address, HASH_A, ts, { url: 'https://evil.example/kyc' })
          )
      ).to.be.revertedWithCustomError(registry, 'InvalidRequestUrl');
    });

    it('rejects non-passing kycStatus and enforces kycLevel length 1..32 bytes', async () => {
      const ts = await nowMs(-10n);

      await expect(
        registry
          .connect(alice)
          .registerKycOnly(
            BINANCE_EXCHANGE_ID,
            buildKycAttestation(alice.address, HASH_A, ts, { kycStatus: '0' })
          )
      ).to.be.revertedWithCustomError(registry, 'KycNotPassed');

      await expect(
        registry
          .connect(alice)
          .registerKycOnly(
            BINANCE_EXCHANGE_ID,
            buildKycAttestation(alice.address, HASH_A, ts, { kycLevel: '' })
          )
      ).to.be.revertedWithCustomError(registry, 'InvalidKycLevel');

      await expect(
        registry
          .connect(alice)
          .registerKycOnly(
            BINANCE_EXCHANGE_ID,
            buildKycAttestation(alice.address, HASH_A, ts, { kycLevel: 'A'.repeat(33) })
          )
      ).to.be.revertedWithCustomError(registry, 'InvalidKycLevel');

      // Exactly 32 bytes succeeds
      const level32 = 'A'.repeat(32);
      await registry
        .connect(alice)
        .registerKycOnly(
          BINANCE_EXCHANGE_ID,
          buildKycAttestation(alice.address, HASH_A, ts, { kycLevel: level32 })
        );
      expect((await registry.getRecordV2(alice.address)).kycLevel).to.equal(level32);
    });
  });

  describe('Freshness, Replay, Account Uniqueness, Expiry, Soulbound & Admin', () => {
    it('enforces 15m freshness, 10m pair window, replay protection, and 1:1 accountHash linking', async () => {
      const staleTs = await nowMs(-(15n * 60n + 10n));
      const freshTs = await nowMs(-10n);

      await expect(
        registry
          .connect(alice)
          .registerKycOnly(BINANCE_EXCHANGE_ID, buildKycAttestation(alice.address, HASH_A, staleTs))
      ).to.be.revertedWithCustomError(registry, 'StaleProof');

      const ts12mOld = await nowMs(-(12n * 60n));
      await expect(
        registry
          .connect(alice)
          .verifyAndRegister(
            BINANCE_EXCHANGE_ID,
            Tier.Bronze,
            buildThresholdAttestation(alice.address, '0', ts12mOld),
            buildKycAttestation(alice.address, HASH_A, freshTs)
          )
      ).to.be.revertedWithCustomError(registry, 'ProofPairWindowExceeded');

      // Replay KYC proof across registerKycOnly -> verifyAndRegister fails
      const kycAtt = buildKycAttestation(alice.address, HASH_A, freshTs);
      await registry.connect(alice).registerKycOnly(BINANCE_EXCHANGE_ID, kycAtt);

      await expect(
        registry
          .connect(alice)
          .verifyAndRegister(
            BINANCE_EXCHANGE_ID,
            Tier.Bronze,
            buildThresholdAttestation(alice.address, '0', freshTs),
            kycAtt
          )
      ).to.be.revertedWithCustomError(registry, 'ProofAlreadyUsed');

      // Another wallet reusing HASH_A fails
      await expect(
        registry
          .connect(bob)
          .registerKycOnly(
            BINANCE_EXCHANGE_ID,
            buildKycAttestation(bob.address, HASH_A, await nowMs(-2n))
          )
      ).to.be.revertedWithCustomError(registry, 'AccountHashAlreadyLinked');
    });

    it('enforces 30-day expiry, soulbound transfers, and owner-only setters including setVerifier', async () => {
      const ts = await nowMs(-10n);
      await registry
        .connect(alice)
        .verifyAndRegister(
          BINANCE_EXCHANGE_ID,
          Tier.Gold,
          buildThresholdAttestation(alice.address, '0.15', ts),
          buildKycAttestation(alice.address, HASH_A, ts)
        );
      const tokenId = await registry.badgeTokenId(alice.address);

      await expect(
        registry.connect(alice).transferFrom(alice.address, bob.address, tokenId)
      ).to.be.revertedWithCustomError(registry, 'SoulboundNonTransferable');
      await expect(
        registry.connect(alice).approve(bob.address, tokenId)
      ).to.be.revertedWithCustomError(registry, 'SoulboundNonTransferable');
      await expect(
        registry.connect(alice).setApprovalForAll(bob.address, true)
      ).to.be.revertedWithCustomError(registry, 'SoulboundNonTransferable');

      await time.increase(30n * 86400n);
      expect(await registry.getTier(alice.address)).to.equal(Tier.None);
      await expect(gated.connect(alice).bronzeAction()).to.be.revertedWithCustomError(
        gated,
        'InsufficientTraderTier'
      );

      // Non-owner setters revert
      await expect(
        registry.connect(alice).setVerifier(bob.address)
      ).to.be.revertedWithCustomError(registry, 'OwnableUnauthorizedAccount');
      await expect(
        registry.connect(alice).setTierThresholds('-0.05', '0.05', '0.15')
      ).to.be.revertedWithCustomError(registry, 'OwnableUnauthorizedAccount');
      await expect(
        registry.connect(alice).setTimingConfig(600, 300, 7 * 86400)
      ).to.be.revertedWithCustomError(registry, 'OwnableUnauthorizedAccount');

      await registry.connect(owner).setTierThresholds('-0.05', '0.03', '0.10');
      const [b, s, g] = await registry.getTierThresholds();
      expect([b, s, g]).to.deep.equal(['-0.05', '0.03', '0.10']);
    });
  });

  describe('Real Primus V2 Fixtures (pnl-threshold-attestation.json & kyc-binance-attestation.json)', () => {
    async function verifyV2RealFixtures(targetRegistry: TraderRegistryV2) {
      const realThreshold = loadFixture('pnl-threshold-attestation.json');
      const realKyc = loadFixture('kyc-binance-attestation.json');

      const parsedConds = JSON.parse(realThreshold.attConditions) as Array<{ value?: string }>;
      const fixtureThresholdValue = parsedConds[0]?.value;
      expect(typeof fixtureThresholdValue).to.equal('string');
      expect(fixtureThresholdValue!.length).to.be.greaterThan(0);

      // Configure Bronze threshold dynamically to match whatever "value" the untouched fixture contains
      await targetRegistry.connect(owner).setTierThresholds(fixtureThresholdValue!, '0.05', '0.15');

      const pnlSec = BigInt(realThreshold.timestamp) / 1000n;
      const kycSec = BigInt(realKyc.timestamp) / 1000n;
      const minTs = pnlSec < kycSec ? pnlSec : kycSec;
      const maxTs = pnlSec > kycSec ? pnlSec : kycSec;
      const latest = BigInt(await time.latest());
      const requiredMaxAge = (latest > minTs ? latest - minTs : 0n) + 600n;
      const requiredPairWindow = maxTs - minTs + 60n;

      await targetRegistry
        .connect(owner)
        .setTimingConfig(requiredMaxAge, requiredPairWindow, 30n * 86400n);

      const fixtureRecipient = await ethers.resolveAddress(realThreshold.recipient);
      await impersonateAccount(fixtureRecipient);
      await setBalance(fixtureRecipient, ethers.parseEther('1'));
      const fixtureSigner = await ethers.getSigner(fixtureRecipient);

      try {
        await targetRegistry
          .connect(fixtureSigner)
          .verifyAndRegister(BINANCE_EXCHANGE_ID, Tier.Bronze, realThreshold, realKyc);
      } finally {
        await stopImpersonatingAccount(fixtureRecipient);
      }

      expect(await targetRegistry.getTier(fixtureRecipient)).to.equal(Tier.Bronze);
      expect(await targetRegistry.balanceOf(fixtureRecipient)).to.equal(1n);

      const recV2 = await targetRegistry.getRecordV2(fixtureRecipient);
      expect(recV2.kycPassed).to.equal(true);
      expect(recV2.kycLevel).to.equal('INTERMEDIATE');
      expect(recV2.accountHash).to.equal(`0x${HASH_A}`);
    }

    it('accepts untouched real V2 threshold & KYC fixtures with MockPrimusZKTLS', async () => {
      await verifyV2RealFixtures(registry);
    });

    it('accepts untouched real V2 threshold & KYC fixtures with real PrimusZKTLS ECDSA verification', async () => {
      const PrimusFactory = await ethers.getContractFactory('PrimusZKTLS');
      const realPrimus = await PrimusFactory.deploy();
      await realPrimus.initialize(owner.address);
      await realPrimus.setAttestor({
        attestorAddr: '0x5Ed3176045F68617B0958a61ac1868875C98C14d',
        url: 'https://primuslabs.xyz/',
      });
      await registry.connect(owner).setVerifier(await realPrimus.getAddress());

      await verifyV2RealFixtures(registry);
    });

    it('accepts untouched real KYC fixture alone via registerKycOnly (Tier.None, no badge)', async () => {
      const realKyc = loadFixture('kyc-binance-attestation.json');
      const kycSec = BigInt(realKyc.timestamp) / 1000n;
      const latest = BigInt(await time.latest());
      const requiredMaxAge = (latest > kycSec ? latest - kycSec : 0n) + 600n;

      await registry.connect(owner).setTimingConfig(requiredMaxAge, 600n, 30n * 86400n);

      const fixtureRecipient = await ethers.resolveAddress(realKyc.recipient);
      await impersonateAccount(fixtureRecipient);
      await setBalance(fixtureRecipient, ethers.parseEther('1'));
      const fixtureSigner = await ethers.getSigner(fixtureRecipient);

      try {
        await registry.connect(fixtureSigner).registerKycOnly(BINANCE_EXCHANGE_ID, realKyc);
      } finally {
        await stopImpersonatingAccount(fixtureRecipient);
      }

      expect(await registry.getTier(fixtureRecipient)).to.equal(Tier.None);
      expect(await registry.balanceOf(fixtureRecipient)).to.equal(0n);
      const recV2 = await registry.getRecordV2(fixtureRecipient);
      expect(recV2.kycPassed).to.equal(true);
      expect(recV2.kycLevel).to.equal('INTERMEDIATE');
      expect(recV2.accountHash).to.equal(`0x${HASH_A}`);
    });
  });
});
