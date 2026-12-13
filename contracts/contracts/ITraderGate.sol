// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Interface consumed by downstream DeFi/DAO protocols to gate access by verified trading tier.
interface ITraderGate {
    enum Tier {
        None,
        Bronze,
        Silver,
        Gold
    }

    struct TraderRecord {
        Tier tier;
        bytes32 exchangeId;
        bytes32 accountHash;
        uint64 verifiedAt;
        uint64 expiresAt;
        uint64 proofTimestamp;
    }

    /// @notice Returns the trader's current active tier, or Tier.None if unverified or expired.
    function getTier(address trader) external view returns (Tier);

    /// @notice Returns true if the trader holds at least `minTier` and the record has not expired.
    function hasTier(address trader, Tier minTier) external view returns (bool);

    /// @notice Returns true if the trader has an active Bronze or higher verification record.
    function isVerified(address trader) external view returns (bool);

    /// @notice Returns the stored verification record for `trader` (exact PnL is never stored).
    function getRecord(address trader) external view returns (TraderRecord memory);
}
