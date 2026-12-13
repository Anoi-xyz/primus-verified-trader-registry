// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {IPrimusZKTLS, Attestation} from "@primuslabs/zktls-contracts/src/IPrimusZKTLS.sol";

import {ITraderGate} from "./ITraderGate.sol";
import {AttestationParser} from "./libs/AttestationParser.sol";

/// @notice On-chain Verified Trader Registry backed by Primus zkTLS attestations and a soulbound ERC-721 badge.
/// @dev Stores only tier, exchange, timestamps, and a 32-byte account hash; exact PnL values are never persisted.
contract TraderRegistry is ERC721, Ownable, ReentrancyGuard, ITraderGate {
    using Strings for uint256;

    struct ProofSpec {
        string url;
        string method;
        string body;
        string parsePath;
        string dataKey;
        string attConditions;
    }

    struct ExchangeConfig {
        bool enabled;
        ProofSpec pnl;
        ProofSpec ownership;
    }

    bytes32 public constant EXCHANGE_BINANCE = keccak256("BINANCE");
    uint64 public constant MAX_FUTURE_SKEW = 60;

    IPrimusZKTLS public verifier;
    uint64 public maxProofAge = 15 minutes;
    uint64 public maxPairWindow = 10 minutes;
    uint64 public recordDuration = 30 days;

    // Fixed-point 1e8 thresholds: Bronze > bronzeExclusiveMin (0%), Silver >= 5%, Gold >= 15%.
    int256 public bronzeExclusiveMin = 0;
    int256 public silverMin = 5_000_000;
    int256 public goldMin = 15_000_000;

    mapping(bytes32 exchangeId => ExchangeConfig) private _exchanges;
    mapping(address wallet => TraderRecord) private _records;
    mapping(bytes32 accountHash => address wallet) public accountHashOwner;
    mapping(bytes32 proofDigest => bool used) public usedProofDigests;

    event VerifierUpdated(address indexed oldVerifier, address indexed newVerifier);
    event ExchangeConfigUpdated(bytes32 indexed exchangeId, bool enabled);
    event TierThresholdsUpdated(int256 bronzeExclusiveMin, int256 silverMin, int256 goldMin);
    event TimingConfigUpdated(uint64 maxProofAge, uint64 maxPairWindow, uint64 recordDuration);
    event TraderVerified(
        address indexed trader,
        bytes32 indexed exchangeId,
        Tier tier,
        bytes32 indexed accountHash,
        uint64 expiresAt
    );

    error ZeroAddress();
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
    error InvalidAttConditions();
    error ProofFromFuture(uint256 proofTimeSec, uint256 maxAllowedSec);
    error StaleProof(uint256 proofTimeSec, uint256 minAllowedSec);
    error ProofPairWindowExceeded(uint256 pnlTimeSec, uint256 ownershipTimeSec);
    error ProofAlreadyUsed(bytes32 digest);
    error AccountHashAlreadyLinked(bytes32 accountHash, address existingWallet);
    error SoulboundNonTransferable();

    constructor(
        address initialVerifier,
        address initialOwner
    ) ERC721("Verified Trader Badge", "VTRADER") Ownable(initialOwner) {
        if (initialVerifier == address(0) || initialOwner == address(0)) revert ZeroAddress();
        verifier = IPrimusZKTLS(initialVerifier);
        emit VerifierUpdated(address(0), initialVerifier);

        _exchanges[EXCHANGE_BINANCE] = ExchangeConfig({
            enabled: true,
            pnl: ProofSpec({
                url: "https://www.binance.com/bapi/composite/v1/private/bigdata/finance/spot-statistics",
                method: "POST",
                body: '{"recentDays":7}',
                parsePath: "$.data.cumulativeCurrMonth.spotPnlRate",
                dataKey: "spotPnlRate",
                attConditions: '[{"op":"REVEAL_STRING","field":"$.data.cumulativeCurrMonth.spotPnlRate","reveal_id":"spotPnlRate"}]'
            }),
            ownership: ProofSpec({
                url: "https://www.binance.com/bapi/accounts/v1/private/account/get-user-base-info",
                method: "GET",
                body: "",
                parsePath: "$.data.userId",
                dataKey: "SHA256($.data.userId)",
                attConditions: '[{"op":"SHA256","field":"$.data.userId","reveal_id":"userId"}]'
            })
        });
        emit ExchangeConfigUpdated(EXCHANGE_BINANCE, true);
    }

    /// @notice Verifies paired PnL and Account Ownership proofs and records the caller's tier and account hash.
    /// @dev Mints a soulbound ERC-721 badge only when the resulting tier is Bronze or higher.
    function verifyAndRegister(
        bytes32 exchangeId,
        Attestation calldata pnlAttestation,
        Attestation calldata ownershipAttestation
    ) external nonReentrant {
        ExchangeConfig storage cfg = _exchanges[exchangeId];
        if (!cfg.enabled) revert ExchangeNotEnabled(exchangeId);

        (bytes32 accountHash, uint64 pnlTsSec) = _verifyPair(
            cfg,
            pnlAttestation,
            ownershipAttestation
        );
        Tier tier = _resolvePnlTier(pnlAttestation.data, cfg.pnl.dataKey);
        _bindAccountHash(accountHash);

        uint64 expiresAt = uint64(block.timestamp) + recordDuration;
        _records[msg.sender] = TraderRecord({
            tier: tier,
            exchangeId: exchangeId,
            accountHash: accountHash,
            verifiedAt: uint64(block.timestamp),
            expiresAt: expiresAt,
            proofTimestamp: pnlTsSec
        });

        uint256 tokenId = badgeTokenId(msg.sender);
        if (uint8(tier) >= uint8(Tier.Bronze) && _ownerOf(tokenId) == address(0)) {
            _safeMint(msg.sender, tokenId);
        }

        emit TraderVerified(msg.sender, exchangeId, tier, accountHash, expiresAt);
    }

    function _verifyPair(
        ExchangeConfig storage cfg,
        Attestation calldata pnlAttestation,
        Attestation calldata ownershipAttestation
    ) private returns (bytes32 accountHash, uint64 pnlTsSec) {
        (bytes32 pnlDigest, uint64 pnlTs) = _validateAndConsumeProof(pnlAttestation, cfg.pnl);
        (bytes32 ownershipDigest, uint64 ownershipTs) = _validateAndConsumeProof(
            ownershipAttestation,
            cfg.ownership
        );

        // Guard against submitting identical digests even if configs ever overlapped.
        if (pnlDigest == ownershipDigest) revert ProofAlreadyUsed(pnlDigest);

        uint256 pairDelta = pnlTs >= ownershipTs
            ? uint256(pnlTs - ownershipTs)
            : uint256(ownershipTs - pnlTs);
        if (pairDelta > maxPairWindow) {
            revert ProofPairWindowExceeded(pnlTs, ownershipTs);
        }

        string memory hashHex = AttestationParser.extractJsonStringValue(
            ownershipAttestation.data,
            cfg.ownership.dataKey
        );
        accountHash = AttestationParser.parseBytes32Hex(hashHex);
        return (accountHash, pnlTs);
    }

    function _resolvePnlTier(
        string calldata pnlData,
        string storage dataKey
    ) private view returns (Tier) {
        string memory pnlStr = AttestationParser.extractJsonStringValue(pnlData, dataKey);
        int256 pnlScaled = AttestationParser.parseSignedDecimal1e8(pnlStr);
        return _classifyTier(pnlScaled);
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

    function _validateAndConsumeProof(
        Attestation calldata att,
        ProofSpec storage spec
    ) private returns (bytes32 digest, uint64 tsSec) {
        if (att.recipient != msg.sender) revert InvalidRecipient(msg.sender, att.recipient);

        verifier.verifyAttestation(att);

        if (keccak256(bytes(att.request.url)) != keccak256(bytes(spec.url))) {
            revert InvalidRequestUrl();
        }
        if (bytes(att.request.header).length != 0) {
            revert InvalidRequestHeader();
        }
        if (keccak256(bytes(att.request.method)) != keccak256(bytes(spec.method))) {
            revert InvalidRequestMethod();
        }
        if (keccak256(bytes(att.request.body)) != keccak256(bytes(spec.body))) {
            revert InvalidRequestBody();
        }
        if (
            att.reponseResolve.length != 1 ||
            keccak256(bytes(att.reponseResolve[0].parsePath)) != keccak256(bytes(spec.parsePath))
        ) {
            revert InvalidResponseResolve();
        }
        if (keccak256(bytes(att.attConditions)) != keccak256(bytes(spec.attConditions))) {
            revert InvalidAttConditions();
        }

        uint256 attTimeSec = uint256(att.timestamp) / 1000;
        if (attTimeSec > block.timestamp + MAX_FUTURE_SKEW) {
            revert ProofFromFuture(attTimeSec, block.timestamp + MAX_FUTURE_SKEW);
        }
        if (attTimeSec + maxProofAge < block.timestamp) {
            revert StaleProof(attTimeSec, block.timestamp > maxProofAge ? block.timestamp - maxProofAge : 0);
        }

        digest = AttestationParser.encodeAttestation(att);
        if (usedProofDigests[digest]) revert ProofAlreadyUsed(digest);
        usedProofDigests[digest] = true;

        return (digest, uint64(attTimeSec));
    }

    function _classifyTier(int256 pnlScaled) private view returns (Tier) {
        if (pnlScaled >= goldMin) return Tier.Gold;
        if (pnlScaled >= silverMin) return Tier.Silver;
        if (pnlScaled > bronzeExclusiveMin) return Tier.Bronze;
        return Tier.None;
    }

    // ---------- Read & ITraderGate ----------

    function badgeTokenId(address trader) public pure returns (uint256) {
        return uint256(uint160(trader));
    }

    function getExchangeConfig(bytes32 exchangeId) external view returns (ExchangeConfig memory) {
        return _exchanges[exchangeId];
    }

    function getTier(address trader) public view override returns (Tier) {
        TraderRecord storage rec = _records[trader];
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
        return _records[trader];
    }

    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        address ownerAddr = _requireOwned(tokenId);
        TraderRecord storage rec = _records[ownerAddr];
        Tier activeTier = getTier(ownerAddr);
        string memory tierLabel = _tierName(activeTier);
        bool expired = rec.expiresAt != 0 && block.timestamp >= rec.expiresAt;

        string memory json = string.concat(
            '{"name":"Verified Trader Badge #',
            tokenId.toString(),
            '","description":"Soulbound Primus zkTLS trading performance badge (exact PnL never stored).","attributes":[',
            '{"trait_type":"Tier","value":"',
            tierLabel,
            '"},{"trait_type":"Status","value":"',
            expired ? "Expired" : "Active",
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

    function setExchangeConfig(bytes32 exchangeId, ExchangeConfig calldata config) external onlyOwner {
        if (
            exchangeId == bytes32(0) ||
            bytes(config.pnl.url).length == 0 ||
            bytes(config.pnl.method).length == 0 ||
            bytes(config.pnl.parsePath).length == 0 ||
            bytes(config.pnl.dataKey).length == 0 ||
            bytes(config.pnl.attConditions).length == 0 ||
            bytes(config.ownership.url).length == 0 ||
            bytes(config.ownership.method).length == 0 ||
            bytes(config.ownership.parsePath).length == 0 ||
            bytes(config.ownership.dataKey).length == 0 ||
            bytes(config.ownership.attConditions).length == 0
        ) {
            revert InvalidExchangeConfig();
        }
        _exchanges[exchangeId] = config;
        emit ExchangeConfigUpdated(exchangeId, config.enabled);
    }

    function setTierThresholds(
        int256 bronzeExclusiveMin_,
        int256 silverMin_,
        int256 goldMin_
    ) external onlyOwner {
        if (bronzeExclusiveMin_ >= silverMin_ || silverMin_ > goldMin_) {
            revert InvalidTierThresholds();
        }
        bronzeExclusiveMin = bronzeExclusiveMin_;
        silverMin = silverMin_;
        goldMin = goldMin_;
        emit TierThresholdsUpdated(bronzeExclusiveMin_, silverMin_, goldMin_);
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
