// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {IPrimusZKTLS, Attestation} from "@primuslabs/zktls-contracts/src/IPrimusZKTLS.sol";

/// @notice Configurable mock Primus verifier for Hardhat unit tests.
contract MockPrimusZKTLS is IPrimusZKTLS {
    bool public shouldRevert;
    string public revertMessage = "MockPrimusZKTLS: invalid signature";

    function setShouldRevert(bool value) external {
        shouldRevert = value;
    }

    function setRevertMessage(string calldata message) external {
        revertMessage = message;
    }

    function verifyAttestation(Attestation calldata) external view override {
        if (shouldRevert) {
            revert(revertMessage);
        }
    }
}
