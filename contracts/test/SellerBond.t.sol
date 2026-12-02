// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {DeliveryBoard} from "../src/DeliveryBoard.sol";
import {DLBond, SellerBond, IBondToken, IDeliveryBoard} from "../src/SellerBond.sol";

interface Vm {
    function prank(address) external;
    function expectRevert(bytes4) external;
    function warp(uint256) external;
    function sign(uint256, bytes32) external pure returns (uint8, bytes32, bytes32);
    function addr(uint256) external pure returns (address);
}

contract SellerBondTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 constant SELLER_KEY = 0xA11CE;
    uint256 constant BUYER_KEY = 0xBEEF;
    bytes32 constant ID = keccak256("flow");
    bytes32 constant C = keccak256("payload");
    bytes constant CT = hex"0102030405";
    uint64 constant T0 = 1_000_000;
    uint64 constant BY = T0 + 100;
    uint64 constant GRACE = 30;
    bytes32 constant REF = keccak256("flow|tx");

    DeliveryBoard board;
    DLBond token;
    SellerBond bond;
    address seller;
    address buyer;

    function setUp() public {
        vm.warp(T0);
        board = new DeliveryBoard();
        token = new DLBond();
        bond = new SellerBond(IBondToken(address(token)), IDeliveryBoard(address(board)), GRACE);
        seller = vm.addr(SELLER_KEY);
        buyer = vm.addr(BUYER_KEY);
        token.mint(address(this), 100 ether);
        token.approve(address(bond), type(uint256).max);
        bond.depositFor(seller, 10 ether);
    }

    function _sig(uint256 key, bytes32 structHash) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) =
            vm.sign(key, keccak256(abi.encodePacked("\x19\x01", board.DOMAIN_SEPARATOR(), structHash)));
        return abi.encodePacked(r, s, v);
    }

    function _commit() internal {
        board.commit(ID, seller, buyer, C, BY, _sig(SELLER_KEY, keccak256(abi.encode(board.COMMIT_TYPEHASH(), ID, seller, buyer, C, BY))));
    }

    function _deliver() internal {
        board.deliver(ID, CT, _sig(SELLER_KEY, keccak256(abi.encode(board.DELIVER_TYPEHASH(), ID, keccak256(CT)))));
    }

    function _assert(bool ok) internal pure {
        require(ok, "assertion failed");
    }

    function testClaimPaysBuyerWhenNothingPosted() public {
        _commit();
        bond.registerCoverage(ID, 1 ether, REF);
        vm.warp(BY + GRACE);
        vm.expectRevert(SellerBond.DeadlineNotPassed.selector);
        bond.claim(ID);
        vm.warp(BY + GRACE + 1);
        vm.prank(address(0x1234)); // anyone can trigger it; the buyer from the board is paid
        bond.claim(ID);
        _assert(token.balanceOf(buyer) == 1 ether);
        _assert(bond.bonded(seller) == 9 ether && bond.reserved(seller) == 0);
        vm.expectRevert(SellerBond.NotCovered.selector);
        bond.claim(ID);
    }

    function testNoClaimAfterAPostInTime() public {
        _commit();
        bond.registerCoverage(ID, 1 ether, REF);
        vm.warp(BY + GRACE);
        _deliver();
        vm.warp(BY + GRACE + 100);
        vm.expectRevert(SellerBond.PostedInTime.selector);
        bond.claim(ID);
        bond.release(ID);
        _assert(bond.reserved(seller) == 0 && bond.bonded(seller) == 10 ether);
    }

    function testLatePostStillClaimable() public {
        _commit();
        bond.registerCoverage(ID, 1 ether, REF);
        vm.warp(BY + GRACE + 5);
        _deliver();
        vm.expectRevert(SellerBond.NotPostedInTime.selector);
        bond.release(ID);
        bond.claim(ID);
        _assert(token.balanceOf(buyer) == 1 ether);
    }

    function testOnlyOperatorRegistersAndOnlyCommittedOrders() public {
        vm.expectRevert(SellerBond.NotCommitted.selector);
        bond.registerCoverage(ID, 1 ether, REF);
        _commit();
        vm.prank(address(0x1234));
        vm.expectRevert(SellerBond.NotOperator.selector);
        bond.registerCoverage(ID, 1 ether, REF);
        vm.expectRevert(SellerBond.BondTooSmall.selector);
        bond.registerCoverage(ID, 11 ether, REF);
        bond.registerCoverage(ID, 1 ether, REF);
        vm.expectRevert(SellerBond.AlreadyCovered.selector);
        bond.registerCoverage(ID, 1 ether, REF);
    }

    function testWithdrawKeepsReservations() public {
        _commit();
        bond.registerCoverage(ID, 4 ether, REF);
        vm.prank(seller);
        vm.expectRevert(SellerBond.BondTooSmall.selector);
        bond.withdraw(7 ether);
        vm.prank(seller);
        bond.withdraw(6 ether);
        _assert(token.balanceOf(seller) == 6 ether && bond.bonded(seller) == 4 ether);
    }

    function testUncoveredOrderCannotBeClaimed() public {
        _commit();
        vm.warp(BY + GRACE + 1);
        vm.expectRevert(SellerBond.NotCovered.selector);
        bond.claim(ID);
    }
}
