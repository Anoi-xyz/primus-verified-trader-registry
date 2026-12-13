// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {
    Attestation,
    AttNetworkRequest,
    AttNetworkResponseResolve
} from "@primuslabs/zktls-contracts/src/IPrimusZKTLS.sol";

/// @notice Pure parsing and canonical hashing helpers for Primus zkTLS attestations.
library AttestationParser {
    int256 internal constant SCALE = 1e8;
    int256 private constant MAX_INT_PART = type(int256).max / 1e8 - 1;

    error InvalidJsonObject();
    error JsonKeyNotFound(string key);
    error DuplicateJsonKey(string key);
    error ExpectedJsonString(string key);
    error InvalidDecimalString();
    error InvalidHexHash();
    error DecimalOverflow();

    /// @notice Computes Primus's canonical attestation digest (excluding attestors & signatures) for replay protection.
    function encodeAttestation(Attestation calldata att) internal pure returns (bytes32) {
        bytes32 reqHash = _encodeRequest(att.request);
        bytes32 respHash = _encodeResponse(att.reponseResolve);
        return keccak256(
            abi.encodePacked(
                att.recipient,
                reqHash,
                respHash,
                att.data,
                att.attConditions,
                att.timestamp,
                att.additionParams
            )
        );
    }

    function _encodeRequest(AttNetworkRequest calldata request) private pure returns (bytes32) {
        return keccak256(abi.encodePacked(request.url, request.header, request.method, request.body));
    }

    function _encodeResponse(
        AttNetworkResponseResolve[] calldata reponse
    ) private pure returns (bytes32) {
        bytes memory encodeData;
        for (uint256 i = 0; i < reponse.length; i++) {
            encodeData = abi.encodePacked(
                encodeData,
                reponse[i].keyName,
                reponse[i].parseType,
                reponse[i].parsePath
            );
        }
        return keccak256(encodeData);
    }

    /// @notice Extracts a top-level string property from a JSON object string.
    /// @dev Walks the JSON structure strictly so escaped strings inside other values cannot spoof keys.
    function extractJsonStringValue(
        string memory jsonStr,
        string memory targetKey
    ) internal pure returns (string memory) {
        bytes memory src = bytes(jsonStr);
        bytes memory keyBytes = bytes(targetKey);
        uint256 len = src.length;
        uint256 i = _skipWs(src, 0);
        if (i >= len || src[i] != "{") revert InvalidJsonObject();
        i = _skipWs(src, i + 1);

        bool found = false;
        uint256 valStart = 0;
        uint256 valEnd = 0;

        if (i < len && src[i] == "}") {
            i = _skipWs(src, i + 1);
            if (i != len) revert InvalidJsonObject();
            revert JsonKeyNotFound(targetKey);
        }

        while (true) {
            if (i >= len || src[i] != '"') revert InvalidJsonObject();
            (uint256 kStart, uint256 kEnd, uint256 nextIdx) = _scanJsonString(src, i);
            bool keyMatches = _sliceEquals(src, kStart, kEnd, keyBytes);

            i = _skipWs(src, nextIdx);
            if (i >= len || src[i] != ":") revert InvalidJsonObject();
            i = _skipWs(src, i + 1);
            if (i >= len) revert InvalidJsonObject();

            if (src[i] == '"') {
                (uint256 vStart, uint256 vEnd, uint256 afterVal) = _scanJsonString(src, i);
                if (keyMatches) {
                    if (found) revert DuplicateJsonKey(targetKey);
                    found = true;
                    valStart = vStart;
                    valEnd = vEnd;
                }
                i = afterVal;
            } else {
                if (keyMatches) revert ExpectedJsonString(targetKey);
                i = _skipJsonValue(src, i);
            }

            i = _skipWs(src, i);
            if (i >= len) revert InvalidJsonObject();
            if (src[i] == ",") {
                i = _skipWs(src, i + 1);
                continue;
            }
            if (src[i] == "}") {
                i = _skipWs(src, i + 1);
                break;
            }
            revert InvalidJsonObject();
        }

        if (i != len) revert InvalidJsonObject();
        if (!found) revert JsonKeyNotFound(targetKey);

        bytes memory out = new bytes(valEnd - valStart);
        for (uint256 j = 0; j < out.length; j++) {
            bytes1 ch = src[valStart + j];
            // Primus numeric / hex outputs contain plain ASCII without escape sequences.
            if (ch == "\\") revert InvalidJsonObject();
            out[j] = ch;
        }
        return string(out);
    }

    /// @notice Parses a signed decimal ASCII string (e.g. "-0.01180000") into fixed-point 1e8.
    function parseSignedDecimal1e8(string memory raw) internal pure returns (int256) {
        bytes memory b = bytes(raw);
        uint256 len = b.length;
        if (len == 0) revert InvalidDecimalString();

        uint256 i = 0;
        bool negative = false;
        if (b[0] == "-") {
            negative = true;
            i = 1;
            if (i >= len) revert InvalidDecimalString();
        }

        uint256 intDigits = 0;
        int256 intPart = 0;
        while (i < len && b[i] != ".") {
            uint8 c = uint8(b[i]);
            if (c < 48 || c > 57) revert InvalidDecimalString();
            if (intPart > (MAX_INT_PART - int256(uint256(c - 48))) / 10) revert DecimalOverflow();
            intPart = intPart * 10 + int256(uint256(c - 48));
            intDigits++;
            i++;
        }
        if (intDigits == 0) revert InvalidDecimalString();

        int256 fracPart = 0;
        if (i < len) {
            // Current byte is '.'
            i++;
            if (i >= len) revert InvalidDecimalString();

            uint256 fracDigits = 0;
            int256 mult = SCALE / 10;
            while (i < len) {
                uint8 c = uint8(b[i]);
                if (c < 48 || c > 57) revert InvalidDecimalString();
                if (mult > 0) {
                    fracPart += int256(uint256(c - 48)) * mult;
                    mult /= 10;
                }
                fracDigits++;
                i++;
            }
            if (fracDigits == 0) revert InvalidDecimalString();
        }

        int256 magnitude = intPart * SCALE + fracPart;
        if (magnitude == 0) return 0;
        return negative ? -magnitude : magnitude;
    }

    /// @notice Parses a 64-character hex string (without 0x prefix) into a non-zero bytes32.
    function parseBytes32Hex(string memory hexStr) internal pure returns (bytes32) {
        bytes memory b = bytes(hexStr);
        if (b.length != 64) revert InvalidHexHash();

        uint256 acc = 0;
        for (uint256 i = 0; i < 64; i++) {
            uint8 c = uint8(b[i]);
            uint8 nibble;
            if (c >= 48 && c <= 57) {
                nibble = c - 48;
            } else if (c >= 97 && c <= 102) {
                nibble = c - 87;
            } else if (c >= 65 && c <= 70) {
                nibble = c - 55;
            } else {
                revert InvalidHexHash();
            }
            acc = (acc << 4) | uint256(nibble);
        }

        bytes32 result = bytes32(acc);
        if (result == bytes32(0)) revert InvalidHexHash();
        return result;
    }

    function _skipWs(bytes memory src, uint256 i) private pure returns (uint256) {
        while (i < src.length) {
            bytes1 c = src[i];
            if (c == " " || c == "\n" || c == "\r" || c == "\t") {
                i++;
            } else {
                break;
            }
        }
        return i;
    }

    function _scanJsonString(
        bytes memory src,
        uint256 openQuoteIdx
    ) private pure returns (uint256 contentStart, uint256 contentEnd, uint256 afterCloseQuote) {
        uint256 i = openQuoteIdx + 1;
        contentStart = i;
        while (i < src.length) {
            bytes1 c = src[i];
            if (c == '"') {
                return (contentStart, i, i + 1);
            }
            if (c == "\\") {
                i += 2;
                if (i > src.length) revert InvalidJsonObject();
                continue;
            }
            if (uint8(c) < 0x20) revert InvalidJsonObject();
            i++;
        }
        revert InvalidJsonObject();
    }

    function _skipJsonValue(bytes memory src, uint256 i) private pure returns (uint256) {
        bytes1 first = src[i];
        if (first == "{" || first == "[") {
            uint256 depth = 0;
            while (i < src.length) {
                bytes1 c = src[i];
                if (c == '"') {
                    (, , i) = _scanJsonString(src, i);
                    continue;
                }
                if (c == "{" || c == "[") {
                    depth++;
                } else if (c == "}" || c == "]") {
                    depth--;
                    if (depth == 0) return i + 1;
                }
                i++;
            }
            revert InvalidJsonObject();
        }

        uint256 start = i;
        while (i < src.length) {
            bytes1 c = src[i];
            if (c == "," || c == "}" || c == " " || c == "\n" || c == "\r" || c == "\t") {
                break;
            }
            i++;
        }
        if (i == start) revert InvalidJsonObject();
        return i;
    }

    function _sliceEquals(
        bytes memory src,
        uint256 start,
        uint256 end,
        bytes memory target
    ) private pure returns (bool) {
        if (end - start != target.length) return false;
        for (uint256 i = 0; i < target.length; i++) {
            if (src[start + i] != target[i]) return false;
        }
        return true;
    }
}
