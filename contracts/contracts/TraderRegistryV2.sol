// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {IPrimusZKTLS, Attestation} from "@primuslabs/zktls-contracts/src/IPrimusZKTLS.sol";

import {ITraderGate} from "./ITraderGate.sol";
import {ITraderGateV2} from "./ITraderGateV2.sol";
import {AttestationParser} from "./libs/AttestationParser.sol";

/// @notice V2 Verified Trader Registry using Primus ">" PnL threshold proofs and Binance KYC proofs.
/// @dev Threshold proofs keep data == "{}" with reveal_id == null so no PnL number is ever disclosed;
///      KYC proves SHA256(userId), kycStatus, and passKycLevel (<= 32 bytes).
contract TraderRegistryV2 is ERC721, Ownable, ReentrancyGuard, ITraderGateV2 {
    using Strings for uint256;

    struct ThresholdSpec {
        string url;
        string method;
        string body;
        string parsePath;
    }

    struct KycSpec {
        string url;
        string method;
        string body;
        string attConditions;
        string statusParsePath;
        string userIdParsePath;
        string levelParsePath;
        string statusKey;
        string expectedPassingStatus;
        string userHashKey;
        string levelKey;
    }

    struct ExchangeConfigV2 {
        bool enabled;
        ThresholdSpec pnl;
        KycSpec kyc;
    }

    struct TierThresholdStrings {
        string bronze;
        string silver;
        string gold;
    }

    bytes32 public constant EXCHANGE_BINANCE = keccak256("BINANCE");
    uint64 public constant MAX_FUTURE_SKEW = 60;
    uint256 public constant MAX_KYC_LEVEL_BYTES = 32;

    IPrimusZKTLS public verifier;
    uint64 public maxProofAge = 15 minutes;
    uint64 public maxPairWindow = 10 minutes;
    uint64 public recordDuration = 30 days;

    TierThresholdStrings private _thresholds;
    mapping(bytes32 exchangeId => ExchangeConfigV2) private _exchanges;
    mapping(address wallet => TraderRecordV2) private _records;
    mapping(bytes32 accountHash => address wallet) public accountHashOwner;
    mapping(bytes32 proofDigest => bool used) public usedProofDigests;

    event VerifierUpdated(address indexed oldVerifier, address indexed newVerifier);
    event ExchangeConfigUpdated(bytes32 indexed exchangeId, bool enabled);
    event TierThresholdsUpdated(string bronze, string silver, string gold);
    event TimingConfigUpdated(uint64 maxProofAge, uint64 maxPairWindow, uint64 recordDuration);
    event TraderVerifiedV2(
        address indexed trader,
        bytes32 indexed exchangeId,
        Tier tier,
        bytes32 indexed accountHash,
        bool kycPassed,
        string kycLevel,
        uint64 expiresAt
    );

    error ZeroAddress();
    error InvalidClaimedTier(Tier claimed);
    error ExchangeNotEnabled(bytes32 exchangeId);
    error InvalidExchangeConfig();
    error InvalidTierThresholds();
    error InvalidTimingConfig();
    error InvalidRecipient(address expected, address actual);
    error InvalidRequestUrl();
    error InvalidRequestHeader();
    error InvalidRequestMethod();
    error InvalidRequestBody();
    error InvalidResponseResolve();
    error InvalidProofData();
    error InvalidAttConditions();
    error KycNotPassed(string actualStatus);
    error InvalidKycLevel();
    error ProofFromFuture(uint256 proofTimeSec, uint256 maxAllowedSec);
    error StaleProof(uint256 proofTimeSec, uint256 minAllowedSec);
    error ProofPairWindowExceeded(uint256 thresholdTimeSec, uint256 kycTimeSec);
    error ProofAlreadyUsed(bytes32 digest);
    error AccountHashAlreadyLinked(bytes32 accountHash, address existingWallet);
    error SoulboundNonTransferable();

    constructor(
        address initialVerifier,
        address initialOwner
    ) ERC721("Verified Trader Badge V2", "VTRADER2") Ownable(initialOwner) {
        if (initialVerifier == address(0) || initialOwner == address(0)) revert ZeroAddress();
        verifier = IPrimusZKTLS(initialVerifier);
        emit VerifierUpdated(address(0), initialVerifier);

        _thresholds = TierThresholdStrings({bronze: "0", silver: "0.05", gold: "0.15"});
        emit TierThresholdsUpdated("0", "0.05", "0.15");

        _exchanges[EXCHANGE_BINANCE] = ExchangeConfigV2({
            enabled: true,
            pnl: ThresholdSpec({
                url: "https://www.binance.com/bapi/composite/v1/private/bigdata/finance/spot-statistics",
                method: "POST",
                body: '{"recentDays":7}',
                parsePath: "$.data.cumulativeCurrMonth.spotPnlRate"
            }),
            kyc: KycSpec({
                url: "https://www.binance.com/bapi/kyc/v2/private/certificate/user-kyc/current-kyc-status",
                method: "POST",
                body: "{}",
                attConditions: '[{"op":"REVEAL_STRING","field":"$.data.kycStatus","reveal_id":"kycStatus"},{"op":"SHA256","field":"$.data.userId","reveal_id":"userId"},{"op":"REVEAL_STRING","field":"$.data.passKycLevel","reveal_id":"passKycLevel"}]',
                statusParsePath: "$.data.kycStatus",
                userIdParsePath: "$.data.userId",
                levelParsePath: "$.data.passKycLevel",
                statusKey: "kycStatus",
                expectedPassingStatus: "1",
                userHashKey: "SHA256($.data.userId)",
                levelKey: "passKycLevel"
            })
        });
        emit ExchangeConfigUpdated(EXCHANGE_BINANCE, true);
    }

    /// @notice Verifies a claimed Bronze/Silver/Gold ">" threshold proof paired with a Binance KYC proof.
    /// @dev Mints the caller's soulbound badge if not yet held.
    function verifyAndRegister(
        bytes32 exchangeId,
        Tier claimedTier,
        Attestation calldata thresholdAttestation,
        Attestation calldata kycAttestation
    ) external nonReentrant {
        if (claimedTier == Tier.None) revert InvalidClaimedTier(claimedTier);

        ExchangeConfigV2 storage cfg = _exchanges[exchangeId];
        if (!cfg.enabled) revert ExchangeNotEnabled(exchangeId);

        (bytes32 thresholdDigest, uint64 thresholdTsSec) = _validateThresholdProof(
            thresholdAttestation,
            cfg.pnl,
            claimedTier
        );
        (
            bytes32 kycDigest,
            uint64 kycTsSec,
            bytes32 accountHash,
            string memory kycLevel
        ) = _validateAndExtractKyc(kycAttestation, cfg.kyc);

        if (thresholdDigest == kycDigest) revert ProofAlreadyUsed(thresholdDigest);

        uint256 pairDelta = thresholdTsSec >= kycTsSec
            ? uint256(thresholdTsSec - kycTsSec)
            : uint256(kycTsSec - thresholdTsSec);
        if (pairDelta > maxPairWindow) {
            revert ProofPairWindowExceeded(thresholdTsSec, kycTsSec);
        }

        _storeVerification(
            exchangeId,
            claimedTier,
            accountHash,
            kycLevel,
            thresholdTsSec,
            true
        );
    }

    /// @notice Registers or replaces the caller's record at Tier.None using only a passing KYC proof.
    /// @dev Never mints a soulbound badge; if the wallet had an active record, it is replaced with Tier.None.
    function registerKycOnly(
        bytes32 exchangeId,
        Attestation calldata kycAttestation
    ) external nonReentrant {
        ExchangeConfigV2 storage cfg = _exchanges[exchangeId];
        if (!cfg.enabled) revert ExchangeNotEnabled(exchangeId);

        (
            ,
            uint64 kycTsSec,
            bytes32 accountHash,
            string memory kycLevel
        ) = _validateAndExtractKyc(kycAttestation, cfg.kyc);

        _storeVerification(exchangeId, Tier.None, accountHash, kycLevel, kycTsSec, false);
    }

    function _storeVerification(
        bytes32 exchangeId,
        Tier tier,
        bytes32 accountHash,
        string memory kycLevel,
        uint64 proofTimestamp,
        bool mintBadgeIfEligible
    ) private {
        _bindAccountHash(accountHash);

        uint64 expiresAt = uint64(block.timestamp) + recordDuration;
        _records[msg.sender] = TraderRecordV2({
            tier: tier,
            kycPassed: true,
            exchangeId: exchangeId,
            accountHash: accountHash,
            verifiedAt: uint64(block.timestamp),
            expiresAt: expiresAt,
            proofTimestamp: proofTimestamp,
            kycLevel: kycLevel
        });

        if (mintBadgeIfEligible && uint8(tier) >= uint8(Tier.Bronze)) {
            uint256 tokenId = badgeTokenId(msg.sender);
            if (_ownerOf(tokenId) == address(0)) {
                _safeMint(msg.sender, tokenId);
            }
        }

        emit TraderVerifiedV2(msg.sender, exchangeId, tier, accountHash, true, kycLevel, expiresAt);
    }

    function _validateThresholdProof(
        Attestation calldata att,
        ThresholdSpec storage spec,
        Tier claimedTier
    ) private returns (bytes32 digest, uint64 tsSec) {
        _checkCommonEnvelope(att, spec.url, spec.method, spec.body);

        if (
            att.reponseResolve.length != 1 ||
            bytes(att.reponseResolve[0].keyName).length != 0 ||
            keccak256(bytes(att.reponseResolve[0].parsePath)) != keccak256(bytes(spec.parsePath))
        ) {
            revert InvalidResponseResolve();
        }
        if (keccak256(bytes(att.data)) != keccak256(bytes("{}"))) {
            revert InvalidProofData();
        }

        string memory expectedConditions = _buildThresholdConditions(spec.parsePath, claimedTier);
        if (keccak256(bytes(att.attConditions)) != keccak256(bytes(expectedConditions))) {
            revert InvalidAttConditions();
        }

        return _consumeFreshDigest(att);
    }

    function _validateAndExtractKyc(
        Attestation calldata att,
        KycSpec storage spec
    ) private returns (bytes32 digest, uint64 tsSec, bytes32 accountHash, string memory kycLevel) {
        _checkCommonEnvelope(att, spec.url, spec.method, spec.body);

        if (
            att.reponseResolve.length != 3 ||
            keccak256(bytes(att.reponseResolve[0].keyName)) != keccak256(bytes(spec.statusKey)) ||
            keccak256(bytes(att.reponseResolve[0].parsePath)) !=
            keccak256(bytes(spec.statusParsePath)) ||
            keccak256(bytes(att.reponseResolve[1].keyName)) != keccak256(bytes("userId")) ||
            keccak256(bytes(att.reponseResolve[1].parsePath)) !=
            keccak256(bytes(spec.userIdParsePath)) ||
            keccak256(bytes(att.reponseResolve[2].keyName)) != keccak256(bytes(spec.levelKey)) ||
            keccak256(bytes(att.reponseResolve[2].parsePath)) !=
            keccak256(bytes(spec.levelParsePath))
        ) {
            revert InvalidResponseResolve();
        }
        if (keccak256(bytes(att.attConditions)) != keccak256(bytes(spec.attConditions))) {
            revert InvalidAttConditions();
        }

        (digest, tsSec) = _consumeFreshDigest(att);

        string memory kycStatus = AttestationParser.extractJsonStringValue(
            att.data,
            spec.statusKey
        );
        if (keccak256(bytes(kycStatus)) != keccak256(bytes(spec.expectedPassingStatus))) {
            revert KycNotPassed(kycStatus);
        }

        kycLevel = AttestationParser.extractJsonStringValue(att.data, spec.levelKey);
        uint256 levelLen = bytes(kycLevel).length;
        if (levelLen == 0 || levelLen > MAX_KYC_LEVEL_BYTES) {
            revert InvalidKycLevel();
        }

        string memory hashHex = AttestationParser.extractJsonStringValue(att.data, spec.userHashKey);
        accountHash = AttestationParser.parseBytes32Hex(hashHex);
    }

    function _checkCommonEnvelope(
        Attestation calldata att,
        string storage expectedUrl,
        string storage expectedMethod,
        string storage expectedBody
    ) private view {
        if (att.recipient != msg.sender) revert InvalidRecipient(msg.sender, att.recipient);

        verifier.verifyAttestation(att);

        if (keccak256(bytes(att.request.url)) != keccak256(bytes(expectedUrl))) {
            revert InvalidRequestUrl();
        }
        if (bytes(att.request.header).length != 0) {
            revert InvalidRequestHeader();
        }
        if (keccak256(bytes(att.request.method)) != keccak256(bytes(expectedMethod))) {
            revert InvalidRequestMethod();
        }
        if (keccak256(bytes(att.request.body)) != keccak256(bytes(expectedBody))) {
            revert InvalidRequestBody();
        }
    }

    function _consumeFreshDigest(
        Attestation calldata att
    ) private returns (bytes32 digest, uint64 tsSec) {
        uint256 attTimeSec = uint256(att.timestamp) / 1000;
        if (attTimeSec > block.timestamp + MAX_FUTURE_SKEW) {
            revert ProofFromFuture(attTimeSec, block.timestamp + MAX_FUTURE_SKEW);
        }
        if (attTimeSec + maxProofAge < block.timestamp) {
            revert StaleProof(
                attTimeSec,
                block.timestamp > maxProofAge ? block.timestamp - maxProofAge : 0
            );
        }

        digest = AttestationParser.encodeAttestation(att);
        if (usedProofDigests[digest]) revert ProofAlreadyUsed(digest);
        usedProofDigests[digest] = true;

        return (digest, uint64(attTimeSec));
    }

    function _bindAccountHash(bytes32 accountHash) private {
        address existingOwner = accountHashOwner[accountHash];
        if (existingOwner != address(0) && existingOwner != msg.sender) {
            revert AccountHashAlreadyLinked(accountHash, existingOwner);
        }

        bytes32 previousHash = _records[msg.sender].accountHash;
        if (previousHash != bytes32(0) && previousHash != accountHash) {
            delete accountHashOwner[previousHash];
        }
        accountHashOwner[accountHash] = msg.sender;
    }

    function _buildThresholdConditions(
        string storage parsePath,
        Tier claimedTier
    ) private view returns (string memory) {
        string memory thresholdStr;
        if (claimedTier == Tier.Gold) {
            thresholdStr = _thresholds.gold;
        } else if (claimedTier == Tier.Silver) {
            thresholdStr = _thresholds.silver;
        } else {
            thresholdStr = _thresholds.bronze;
        }
        return
            string.concat(
                '[{"op":">","field":"',
                parsePath,
                '","value":"',
                thresholdStr,
                '","reveal_id":null}]'
            );
    }

    // ---------- Read & ITraderGateV2 ----------

    function badgeTokenId(address trader) public pure returns (uint256) {
        return uint256(uint160(trader));
    }

    function getExchangeConfig(
        bytes32 exchangeId
    ) external view returns (ExchangeConfigV2 memory) {
        return _exchanges[exchangeId];
    }

    function getTierThresholds()
        external
        view
        override
        returns (string memory bronze, string memory silver, string memory gold)
    {
        return (_thresholds.bronze, _thresholds.silver, _thresholds.gold);
    }

    function getTier(address trader) public view override returns (Tier) {
        TraderRecordV2 storage rec = _records[trader];
        if (rec.expiresAt == 0 || block.timestamp >= rec.expiresAt) {
            return Tier.None;
        }
        return rec.tier;
    }

    function hasTier(address trader, Tier minTier) external view override returns (bool) {
        return uint8(getTier(trader)) >= uint8(minTier);
    }

    function isVerified(address trader) external view override returns (bool) {
        return uint8(getTier(trader)) >= uint8(Tier.Bronze);
    }

    function getRecord(address trader) external view override returns (TraderRecord memory) {
        TraderRecordV2 storage rec = _records[trader];
        return
            TraderRecord({
                tier: rec.tier,
                exchangeId: rec.exchangeId,
                accountHash: rec.accountHash,
                verifiedAt: rec.verifiedAt,
                expiresAt: rec.expiresAt,
                proofTimestamp: rec.proofTimestamp
            });
    }

    function getRecordV2(address trader) external view override returns (TraderRecordV2 memory) {
        return _records[trader];
    }

    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        address ownerAddr = _requireOwned(tokenId);
        TraderRecordV2 storage rec = _records[ownerAddr];
        Tier activeTier = getTier(ownerAddr);
        bool expired = rec.expiresAt != 0 && block.timestamp >= rec.expiresAt;

        string memory json = string.concat(
            '{"name":"Verified Trader Badge V2 #',
            tokenId.toString(),
            '","description":"Soulbound Primus zkTLS performance & KYC badge (exact PnL never proven or stored).","attributes":[',
            '{"trait_type":"Tier","value":"',
            _tierName(activeTier),
            '"},{"trait_type":"Status","value":"',
            expired ? "Expired" : "Active",
            '"},{"trait_type":"KYC Level","value":"',
            rec.kycLevel,
            '"},{"trait_type":"ExpiresAt","display_type":"date","value":',
            uint256(rec.expiresAt).toString(),
            '},{"trait_type":"AccountHash","value":"',
            Strings.toHexString(uint256(rec.accountHash), 32),
            '"}]}'
        );

        return string.concat("data:application/json;base64,", Base64.encode(bytes(json)));
    }

    function _tierName(Tier tier) private pure returns (string memory) {
        if (tier == Tier.Gold) return "Gold";
        if (tier == Tier.Silver) return "Silver";
        if (tier == Tier.Bronze) return "Bronze";
        return "None";
    }

    // ---------- Owner Admin ----------

    function setVerifier(address newVerifier) external onlyOwner {
        if (newVerifier == address(0)) revert ZeroAddress();
        address old = address(verifier);
        verifier = IPrimusZKTLS(newVerifier);
        emit VerifierUpdated(old, newVerifier);
    }

    function setExchangeConfig(
        bytes32 exchangeId,
        ExchangeConfigV2 calldata config
    ) external onlyOwner {
        if (
            exchangeId == bytes32(0) ||
            bytes(config.pnl.url).length == 0 ||
            bytes(config.pnl.method).length == 0 ||
            bytes(config.pnl.parsePath).length == 0 ||
            bytes(config.kyc.url).length == 0 ||
            bytes(config.kyc.method).length == 0 ||
            bytes(config.kyc.attConditions).length == 0 ||
            bytes(config.kyc.statusParsePath).length == 0 ||
            bytes(config.kyc.userIdParsePath).length == 0 ||
            bytes(config.kyc.levelParsePath).length == 0 ||
            bytes(config.kyc.statusKey).length == 0 ||
            bytes(config.kyc.expectedPassingStatus).length == 0 ||
            bytes(config.kyc.userHashKey).length == 0 ||
            bytes(config.kyc.levelKey).length == 0
        ) {
            revert InvalidExchangeConfig();
        }
        _exchanges[exchangeId] = config;
        emit ExchangeConfigUpdated(exchangeId, config.enabled);
    }

    function setTierThresholds(
        string calldata bronze,
        string calldata silver,
        string calldata gold
    ) external onlyOwner {
        if (bytes(bronze).length == 0 || bytes(silver).length == 0 || bytes(gold).length == 0) {
            revert InvalidTierThresholds();
        }
        _thresholds = TierThresholdStrings({bronze: bronze, silver: silver, gold: gold});
        emit TierThresholdsUpdated(bronze, silver, gold);
    }

    function setTimingConfig(
        uint64 maxProofAge_,
        uint64 maxPairWindow_,
        uint64 recordDuration_
    ) external onlyOwner {
        if (maxProofAge_ == 0 || maxPairWindow_ == 0 || recordDuration_ == 0) {
            revert InvalidTimingConfig();
        }
        maxProofAge = maxProofAge_;
        maxPairWindow = maxPairWindow_;
        recordDuration = recordDuration_;
        emit TimingConfigUpdated(maxProofAge_, maxPairWindow_, recordDuration_);
    }

    // ---------- Soulbound Enforcement ----------

    function approve(address, uint256) public pure override {
        revert SoulboundNonTransferable();
    }

    function setApprovalForAll(address, bool) public pure override {
        revert SoulboundNonTransferable();
    }

    function _update(
        address to,
        uint256 tokenId,
        address auth
    ) internal override returns (address) {
        address from = _ownerOf(tokenId);
        if (from != address(0) && to != address(0)) {
            revert SoulboundNonTransferable();
        }
        return super._update(to, tokenId, auth);
    }
}
