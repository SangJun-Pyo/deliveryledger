// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Anchors the hash of a DeliveryLedger case bundle. An anchor is a review input, not an accusation.
contract EvidenceRegistry {
    event CaseAnchored(
        bytes32 indexed caseId, bytes32 evidenceHash, uint8 verdict, uint32 ruleVersion, string uri, uint256 ts
    );

    error NotOperator();
    error EmptyHash();
    error NotNewer(uint32 anchoredRuleVersion);

    address public immutable operator;
    mapping(bytes32 => bytes32) public evidenceOf;
    mapping(bytes32 => uint32) public ruleVersionOf;

    constructor() {
        operator = msg.sender;
    }

    /// @dev One anchor per case; only a strictly higher rule version may supersede it.
    function anchor(bytes32 caseId, bytes32 evidenceHash, uint8 verdict, uint32 ruleVersion, string calldata uri)
        external
    {
        if (msg.sender != operator) revert NotOperator();
        if (evidenceHash == bytes32(0)) revert EmptyHash();
        if (evidenceOf[caseId] != bytes32(0) && ruleVersion <= ruleVersionOf[caseId]) {
            revert NotNewer(ruleVersionOf[caseId]);
        }
        evidenceOf[caseId] = evidenceHash;
        ruleVersionOf[caseId] = ruleVersion;
        emit CaseAnchored(caseId, evidenceHash, verdict, ruleVersion, uri, block.timestamp);
    }
}
