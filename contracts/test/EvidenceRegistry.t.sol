// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {EvidenceRegistry} from "../src/EvidenceRegistry.sol";

interface Vm {
    function prank(address) external;
    function expectRevert(bytes calldata) external;
    function expectEmit(bool, bool, bool, bool) external;
    function warp(uint256) external;
}

contract EvidenceRegistryTest {
    event CaseAnchored(
        bytes32 indexed caseId, bytes32 evidenceHash, uint8 verdict, uint32 ruleVersion, string uri, uint256 ts
    );

    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    EvidenceRegistry reg;
    bytes32 constant ID = keccak256("flow");
    bytes32 constant H1 = keccak256("one");
    bytes32 constant H2 = keccak256("two");

    function setUp() public {
        reg = new EvidenceRegistry();
    }

    function testOperatorIsDeployer() public view {
        require(reg.operator() == address(this));
    }

    function testAnchorStoresAndEmitsEveryField() public {
        vm.warp(1234567);
        vm.expectEmit(true, true, true, true);
        emit CaseAnchored(ID, H1, 3, 1, "/cases/x/evidence", 1234567);
        reg.anchor(ID, H1, 3, 1, "/cases/x/evidence");
        require(reg.evidenceOf(ID) == H1 && reg.ruleVersionOf(ID) == 1);
        require(reg.evidenceOf(keccak256("other")) == bytes32(0));
    }

    function testFuzzOnlyOperator(address who) public {
        if (who == address(this)) return;
        vm.prank(who);
        vm.expectRevert(abi.encodeWithSelector(EvidenceRegistry.NotOperator.selector));
        reg.anchor(ID, H1, 1, 1, "");
    }

    function testNoOverwriteWithSameOrLowerVersion() public {
        reg.anchor(ID, H1, 1, 2, "");
        for (uint32 v = 0; v <= 2; v++) {
            vm.expectRevert(abi.encodeWithSelector(EvidenceRegistry.NotNewer.selector, uint32(2)));
            reg.anchor(ID, H2, 1, v, "");
        }
        require(reg.evidenceOf(ID) == H1);
    }

    function testHigherVersionSupersedes() public {
        reg.anchor(ID, H1, 1, 1, "");
        reg.anchor(ID, H2, 2, 2, "");
        require(reg.evidenceOf(ID) == H2 && reg.ruleVersionOf(ID) == 2);
    }

    function testVersionZeroCannotBeOverwrittenByZero() public {
        reg.anchor(ID, H1, 1, 0, "");
        vm.expectRevert(abi.encodeWithSelector(EvidenceRegistry.NotNewer.selector, uint32(0)));
        reg.anchor(ID, H2, 1, 0, "");
    }

    function testRejectsEmptyHash() public {
        vm.expectRevert(abi.encodeWithSelector(EvidenceRegistry.EmptyHash.selector));
        reg.anchor(ID, bytes32(0), 1, 1, "");
    }
}
