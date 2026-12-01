// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {DeliveryBoard} from "../src/DeliveryBoard.sol";

interface Vm {
    function prank(address) external;
    function expectRevert(bytes4) external;
    function expectEmit(bool, bool, bool, bool) external;
    function warp(uint256) external;
    function sign(uint256, bytes32) external pure returns (uint8, bytes32, bytes32);
    function addr(uint256) external pure returns (address);
}

contract DeliveryBoardTest {
    event Committed(
        bytes32 indexed orderId, address indexed seller, address indexed buyer, bytes32 commitment, uint64 deliverBy
    );
    event Delivered(bytes32 indexed orderId, bytes ciphertext, bytes32 ciphertextHash, uint64 at, bool late);
    event KeyRevealed(bytes32 indexed orderId, bytes32 ephemeralPrivKey);
    event DecryptionProof(bytes32 indexed orderId, bytes sharedPoint, bytes proof);

    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 constant N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
    uint256 constant SELLER_KEY = 0xA11CE;
    uint256 constant OTHER_KEY = 0xB0B;
    bytes32 constant ID = keccak256("flow");
    bytes32 constant ID2 = keccak256("flow-2");
    bytes32 constant C = keccak256("payload");
    bytes32 constant EPH = keccak256("ephemeral");
    bytes constant CT = hex"0102030405";
    uint256 constant BUYER_KEY = 0xBEEF;
    address BUYER;
    uint64 constant T0 = 1_000_000;
    uint64 constant BY = T0 + 100;

    DeliveryBoard board;
    address seller;

    function setUp() public {
        vm.warp(T0);
        board = new DeliveryBoard();
        seller = vm.addr(SELLER_KEY);
        BUYER = vm.addr(BUYER_KEY);
    }

    function _sig(uint256 key, DeliveryBoard b, bytes32 structHash) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) =
            vm.sign(key, keccak256(abi.encodePacked("\x19\x01", b.DOMAIN_SEPARATOR(), structHash)));
        return abi.encodePacked(r, s, v);
    }

    function _commitSig(uint256 key, DeliveryBoard b, bytes32 id) internal view returns (bytes memory) {
        return _sig(key, b, keccak256(abi.encode(b.COMMIT_TYPEHASH(), id, seller, BUYER, C, BY)));
    }

    function _deliverSig(uint256 key, bytes32 id, bytes memory ct) internal view returns (bytes memory) {
        return _sig(key, board, keccak256(abi.encode(board.DELIVER_TYPEHASH(), id, keccak256(ct))));
    }

    function _revealSig(uint256 key, bytes32 id, bytes32 eph) internal view returns (bytes memory) {
        return _sig(key, board, keccak256(abi.encode(board.REVEAL_TYPEHASH(), id, eph)));
    }

    function _commit() internal {
        board.commit(ID, seller, BUYER, C, BY, _commitSig(SELLER_KEY, board, ID));
    }

    function _deliver() internal {
        board.deliver(ID, CT, _deliverSig(SELLER_KEY, ID, CT));
    }

    function testFullFlowThroughAnyRelayer() public {
        bytes memory s1 = _commitSig(SELLER_KEY, board, ID);
        bytes memory s2 = _deliverSig(SELLER_KEY, ID, CT);
        bytes memory s3 = _revealSig(SELLER_KEY, ID, EPH);
        vm.expectEmit(true, true, true, true);
        emit Committed(ID, seller, BUYER, C, BY);
        vm.prank(address(0x1234));
        board.commit(ID, seller, BUYER, C, BY, s1);
        vm.warp(T0 + 10);
        vm.expectEmit(true, true, true, true);
        emit Delivered(ID, CT, keccak256(CT), T0 + 10, false);
        board.deliver(ID, CT, s2);
        vm.expectEmit(true, true, true, true);
        emit KeyRevealed(ID, EPH);
        board.revealKey(ID, EPH, s3);
        (address s, address b, bytes32 c, uint64 by, uint64 at, uint64 done, bytes32 h, bool revealed) = board.orders(ID);
        require(s == seller && b == BUYER && c == C && by == BY && at == T0 && done == T0 + 10);
        require(h == keccak256(CT) && revealed);
    }

    function testWrongSignerRejectedEverywhere() public {
        bytes memory bad = _commitSig(OTHER_KEY, board, ID);
        vm.expectRevert(DeliveryBoard.BadSignature.selector);
        board.commit(ID, seller, BUYER, C, BY, bad);
        _commit();
        bad = _deliverSig(OTHER_KEY, ID, CT);
        vm.expectRevert(DeliveryBoard.BadSignature.selector);
        board.deliver(ID, CT, bad);
        _deliver();
        bad = _revealSig(OTHER_KEY, ID, EPH);
        vm.expectRevert(DeliveryBoard.BadSignature.selector);
        board.revealKey(ID, EPH, bad);
    }

    function testSignatureCoversEveryField() public {
        address other = vm.addr(OTHER_KEY);
        bytes memory s = _commitSig(SELLER_KEY, board, ID);
        vm.expectRevert(DeliveryBoard.BadSignature.selector);
        board.commit(ID, seller, address(0xBAD), C, BY, s);
        vm.expectRevert(DeliveryBoard.BadSignature.selector);
        board.commit(ID, seller, BUYER, EPH, BY, s);
        vm.expectRevert(DeliveryBoard.BadSignature.selector);
        board.commit(ID, seller, BUYER, C, BY + 1, s);
        vm.expectRevert(DeliveryBoard.BadSignature.selector);
        board.commit(ID, other, BUYER, C, BY, s);
        _commit();
        s = _deliverSig(SELLER_KEY, ID, CT);
        vm.expectRevert(DeliveryBoard.BadSignature.selector);
        board.deliver(ID, hex"ff", s);
        _deliver();
        s = _revealSig(SELLER_KEY, ID, EPH);
        vm.expectRevert(DeliveryBoard.BadSignature.selector);
        board.revealKey(ID, C, s);
    }

    function testReplayOnAnotherOrderRejected() public {
        bytes memory s = _commitSig(SELLER_KEY, board, ID);
        vm.expectRevert(DeliveryBoard.BadSignature.selector);
        board.commit(ID2, seller, BUYER, C, BY, s);
        _commit();
        board.commit(ID2, seller, BUYER, C, BY, _commitSig(SELLER_KEY, board, ID2));
        s = _deliverSig(SELLER_KEY, ID, CT);
        vm.expectRevert(DeliveryBoard.BadSignature.selector);
        board.deliver(ID2, CT, s);
    }

    function testReplayOnAnotherContractRejected() public {
        DeliveryBoard board2 = new DeliveryBoard();
        bytes memory s = _commitSig(SELLER_KEY, board, ID);
        vm.expectRevert(DeliveryBoard.BadSignature.selector);
        board2.commit(ID, seller, BUYER, C, BY, s);
    }

    function testDoubleActionsRejected() public {
        _commit();
        bytes memory s = _commitSig(SELLER_KEY, board, ID);
        vm.expectRevert(DeliveryBoard.AlreadyCommitted.selector);
        board.commit(ID, seller, BUYER, C, BY, s);
        _deliver();
        s = _deliverSig(SELLER_KEY, ID, hex"aa");
        vm.expectRevert(DeliveryBoard.AlreadyDelivered.selector);
        board.deliver(ID, hex"aa", s);
        board.revealKey(ID, EPH, _revealSig(SELLER_KEY, ID, EPH));
        s = _revealSig(SELLER_KEY, ID, C);
        vm.expectRevert(DeliveryBoard.AlreadyRevealed.selector);
        board.revealKey(ID, C, s);
    }

    function testOrdering() public {
        bytes memory s = _deliverSig(SELLER_KEY, ID, CT);
        vm.expectRevert(DeliveryBoard.NotCommitted.selector);
        board.deliver(ID, CT, s);
        _commit();
        s = _revealSig(SELLER_KEY, ID, EPH);
        vm.expectRevert(DeliveryBoard.NotDelivered.selector);
        board.revealKey(ID, EPH, s);
    }

    function _late(uint256 at, bool late) internal {
        _commit();
        bytes memory s = _deliverSig(SELLER_KEY, ID, CT);
        vm.warp(at);
        vm.expectEmit(true, true, true, true);
        emit Delivered(ID, CT, keccak256(CT), uint64(at), late);
        board.deliver(ID, CT, s);
    }

    function testNotLateAtTheDeadline() public {
        _late(BY, false);
    }

    function testLateOneSecondAfter() public {
        _late(BY + 1, true);
    }

    function testBadInputs() public {
        bytes memory s = _commitSig(SELLER_KEY, board, ID);
        vm.expectRevert(DeliveryBoard.BadInput.selector);
        board.commit(ID, address(0), BUYER, C, BY, s);
        vm.expectRevert(DeliveryBoard.BadInput.selector);
        board.commit(ID, seller, address(0), C, BY, s);
        vm.expectRevert(DeliveryBoard.BadInput.selector);
        board.commit(ID, seller, BUYER, bytes32(0), BY, s);
        vm.expectRevert(DeliveryBoard.BadInput.selector);
        board.commit(ID, seller, BUYER, C, T0, s);
        _commit();
        vm.expectRevert(DeliveryBoard.BadInput.selector);
        board.deliver(ID, "", s);
    }

    function _proofSig(uint256 key, bytes32 id, bytes memory s, bytes memory p) internal view returns (bytes memory) {
        return _sig(key, board, keccak256(abi.encode(board.PROOF_TYPEHASH(), id, keccak256(s), keccak256(p))));
    }

    function testDecryptionProofRecordedOnce() public {
        bytes memory s = new bytes(65);
        bytes memory p = new bytes(64);
        bytes memory sig = _proofSig(BUYER_KEY, ID, s, p);
        vm.expectRevert(DeliveryBoard.NotDelivered.selector);
        board.submitDecryptionProof(ID, s, p, sig);
        _commit();
        vm.expectRevert(DeliveryBoard.NotDelivered.selector);
        board.submitDecryptionProof(ID, s, p, sig);
        _deliver();
        vm.expectEmit(true, true, true, true);
        emit DecryptionProof(ID, s, p);
        vm.prank(address(0x1234));
        board.submitDecryptionProof(ID, s, p, sig);
        require(board.proofSubmitted(ID));
        vm.expectRevert(DeliveryBoard.AlreadyProven.selector);
        board.submitDecryptionProof(ID, s, p, sig);
    }

    function testDecryptionProofNeedsTheBuyer() public {
        bytes memory s = new bytes(65);
        bytes memory p = new bytes(64);
        _commit();
        _deliver();
        bytes memory bad = _proofSig(SELLER_KEY, ID, s, p);
        vm.expectRevert(DeliveryBoard.BadSignature.selector);
        board.submitDecryptionProof(ID, s, p, bad);
        bytes memory sig = _proofSig(BUYER_KEY, ID, s, p);
        s[0] = 0x04;
        vm.expectRevert(DeliveryBoard.BadSignature.selector);
        board.submitDecryptionProof(ID, s, p, sig);
        vm.expectRevert(DeliveryBoard.BadInput.selector);
        board.submitDecryptionProof(ID, new bytes(64), p, sig);
        vm.expectRevert(DeliveryBoard.BadInput.selector);
        board.submitDecryptionProof(ID, s, new bytes(65), sig);
    }

    function testDecryptionProofReplayOnAnotherOrderRejected() public {
        bytes memory s = new bytes(65);
        bytes memory p = new bytes(64);
        _commit();
        _deliver();
        board.commit(ID2, seller, BUYER, C, BY, _commitSig(SELLER_KEY, board, ID2));
        board.deliver(ID2, CT, _deliverSig(SELLER_KEY, ID2, CT));
        bytes memory sig = _proofSig(BUYER_KEY, ID, s, p);
        vm.expectRevert(DeliveryBoard.BadSignature.selector);
        board.submitDecryptionProof(ID2, s, p, sig);
    }

    function testMalformedSignatures() public {
        vm.expectRevert(DeliveryBoard.BadSignature.selector);
        board.commit(ID, seller, BUYER, C, BY, hex"00");
        vm.expectRevert(DeliveryBoard.BadSignature.selector);
        board.commit(ID, seller, BUYER, C, BY, new bytes(65));
        // High-s twin of a valid signature.
        bytes32 h = keccak256(abi.encode(board.COMMIT_TYPEHASH(), ID, seller, BUYER, C, BY));
        (uint8 v, bytes32 r, bytes32 s) =
            vm.sign(SELLER_KEY, keccak256(abi.encodePacked("\x19\x01", board.DOMAIN_SEPARATOR(), h)));
        bytes memory twin = abi.encodePacked(r, bytes32(N - uint256(s)), v == 27 ? uint8(28) : uint8(27));
        vm.expectRevert(DeliveryBoard.BadSignature.selector);
        board.commit(ID, seller, BUYER, C, BY, twin);
    }
}
