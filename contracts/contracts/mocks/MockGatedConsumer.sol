// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {ITraderGate} from "../ITraderGate.sol";
import {TraderGated} from "../TraderGated.sol";

/// @notice Minimal downstream contract demonstrating TraderGated.onlyTier(Tier).
contract MockGatedConsumer is TraderGated {
    uint256 public bronzeCalls;
    uint256 public silverCalls;
    uint256 public goldCalls;

    constructor(address traderGate_) TraderGated(traderGate_) {}

    function bronzeAction() external onlyTier(ITraderGate.Tier.Bronze) {
        bronzeCalls++;
    }

    function silverAction() external onlyTier(ITraderGate.Tier.Silver) {
        silverCalls++;
    }

    function goldAction() external onlyTier(ITraderGate.Tier.Gold) {
        goldCalls++;
    }
}
