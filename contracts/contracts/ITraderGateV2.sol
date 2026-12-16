// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {ITraderGate} from "./ITraderGate.sol";

/// @notice V2 interface extending ITraderGate with Binance KYC status/level and threshold configuration views.
interface ITraderGateV2 is ITraderGate {
    struct TraderRecordV2 {
        Tier tier;
        bool kycPassed;
        bytes32 exchangeId;
        bytes32 accountHash;
        uint64 verifiedAt;
        uint64 expiresAt;
        uint64 proofTimestamp;
        string kycLevel;
    }

    /// @notice Returns the full V2 record for `trader` including KYC status and level.
    function getRecordV2(address trader) external view returns (TraderRecordV2 memory);

    /// @notice Returns the three configured PnL threshold strings for Bronze, Silver, and Gold.
    function getTierThresholds()
        external
        view
        returns (string memory bronze, string memory silver, string memory gold);
}
