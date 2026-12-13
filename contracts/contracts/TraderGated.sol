// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {ITraderGate} from "./ITraderGate.sol";

/// @notice Abstract base contract for downstream contracts that restrict functions by verified trader tier.
abstract contract TraderGated {
    ITraderGate public immutable traderGate;

    error ZeroTraderGate();
    error InsufficientTraderTier(ITraderGate.Tier required, ITraderGate.Tier actual);

    constructor(address traderGate_) {
        if (traderGate_ == address(0)) revert ZeroTraderGate();
        traderGate = ITraderGate(traderGate_);
    }

    modifier onlyTier(ITraderGate.Tier minTier) {
        ITraderGate.Tier actual = traderGate.getTier(msg.sender);
        if (uint8(actual) < uint8(minTier)) {
            revert InsufficientTraderTier(minTier, actual);
        }
        _;
    }
}
