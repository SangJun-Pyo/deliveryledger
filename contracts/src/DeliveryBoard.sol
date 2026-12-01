// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Public witness of deliveries. A seller commits to a payload before payment and posts it encrypted afterwards.
/// Every action carries the EIP-712 signature of its author (the seller, or the buyer for a decryption proof), so
/// whoever relays it pays gas but cannot forge it.
contract DeliveryBoard {
    struct Order {
        address seller;
        address buyer;
        bytes32 commitment;
        uint64 deliverBy;
        uint64 committedAt;
        uint64 deliveredAt;
        bytes32 ciphertextHash;
        bool revealed;
    }

    /// @dev orderId = keccak256(flowId)
    mapping(bytes32 => Order) public orders;
    mapping(bytes32 => bool) public proofSubmitted;

    event Committed(
        bytes32 indexed orderId, address indexed seller, address indexed buyer, bytes32 commitment, uint64 deliverBy
    );
    event Delivered(bytes32 indexed orderId, bytes ciphertext, bytes32 ciphertextHash, uint64 at, bool late);
    event KeyRevealed(bytes32 indexed orderId, bytes32 ephemeralPrivKey);

    event DecryptionProof(bytes32 indexed orderId, bytes sharedPoint, bytes proof);

    error BadSignature();
    error BadInput();
    error AlreadyCommitted();
    error NotCommitted();
    error AlreadyDelivered();
    error NotDelivered();
    error AlreadyRevealed();
    error AlreadyProven();

    bytes32 public constant COMMIT_TYPEHASH =
        keccak256("Commit(bytes32 orderId,address seller,address buyer,bytes32 commitment,uint64 deliverBy)");
    bytes32 public constant DELIVER_TYPEHASH = keccak256("Deliver(bytes32 orderId,bytes32 ciphertextHash)");
    bytes32 public constant REVEAL_TYPEHASH = keccak256("RevealKey(bytes32 orderId,bytes32 ephemeralPrivKey)");
    bytes32 public constant PROOF_TYPEHASH =
        keccak256("DecryptionProof(bytes32 orderId,bytes32 sharedPointHash,bytes32 proofHash)");
    uint256 private constant HALF_N = 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0;

    bytes32 public immutable DOMAIN_SEPARATOR;

    constructor() {
        DOMAIN_SEPARATOR = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("DeliveryBoard"),
                keccak256("1"),
                block.chainid,
                address(this)
            )
        );
    }

    function commit(
        bytes32 orderId,
        address seller,
        address buyer,
        bytes32 commitment,
        uint64 deliverBy,
        bytes calldata sellerSig
    ) external {
        if (orders[orderId].committedAt != 0) revert AlreadyCommitted();
        if (seller == address(0) || buyer == address(0) || commitment == bytes32(0) || deliverBy <= block.timestamp) {
            revert BadInput();
        }
        _check(keccak256(abi.encode(COMMIT_TYPEHASH, orderId, seller, buyer, commitment, deliverBy)), seller, sellerSig);
        Order storage o = orders[orderId];
        o.seller = seller;
        o.buyer = buyer;
        o.commitment = commitment;
        o.deliverBy = deliverBy;
        o.committedAt = uint64(block.timestamp);
        emit Committed(orderId, seller, buyer, commitment, deliverBy);
    }

    /// @dev The ciphertext lives in event data; its hash and the block time are kept in storage.
    function deliver(bytes32 orderId, bytes calldata ciphertext, bytes calldata sellerSig) external {
        Order storage o = orders[orderId];
        if (o.committedAt == 0) revert NotCommitted();
        if (o.deliveredAt != 0) revert AlreadyDelivered();
        if (ciphertext.length == 0) revert BadInput();
        bytes32 h = keccak256(ciphertext);
        _check(keccak256(abi.encode(DELIVER_TYPEHASH, orderId, h)), o.seller, sellerSig);
        o.deliveredAt = uint64(block.timestamp);
        o.ciphertextHash = h;
        emit Delivered(orderId, ciphertext, h, uint64(block.timestamp), block.timestamp > o.deliverBy);
    }

    /// @dev Publishing the per-order ephemeral key lets anyone decrypt this one delivery.
    function revealKey(bytes32 orderId, bytes32 ephemeralPrivKey, bytes calldata sellerSig) external {
        Order storage o = orders[orderId];
        if (o.deliveredAt == 0) revert NotDelivered();
        if (o.revealed) revert AlreadyRevealed();
        _check(keccak256(abi.encode(REVEAL_TYPEHASH, orderId, ephemeralPrivKey)), o.seller, sellerSig);
        o.revealed = true;
        emit KeyRevealed(orderId, ephemeralPrivKey);
    }

    /// @dev Records the buyer's shared point and its DLEQ proof. The proof is verified off-chain, by anyone.
    function submitDecryptionProof(
        bytes32 orderId,
        bytes calldata sharedPoint,
        bytes calldata proof,
        bytes calldata buyerSig
    ) external {
        Order storage o = orders[orderId];
        if (o.deliveredAt == 0) revert NotDelivered();
        if (proofSubmitted[orderId]) revert AlreadyProven();
        if (sharedPoint.length != 65 || proof.length != 64) revert BadInput();
        _check(
            keccak256(abi.encode(PROOF_TYPEHASH, orderId, keccak256(sharedPoint), keccak256(proof))), o.buyer, buyerSig
        );
        proofSubmitted[orderId] = true;
        emit DecryptionProof(orderId, sharedPoint, proof);
    }

    function _check(bytes32 structHash, address signer, bytes calldata sig) private view {
        if (sig.length != 65) revert BadSignature();
        bytes32 r = bytes32(sig[0:32]);
        bytes32 s = bytes32(sig[32:64]);
        uint8 v = uint8(sig[64]);
        if (uint256(s) > HALF_N) revert BadSignature();
        address got = ecrecover(keccak256(abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR, structHash)), v, r, s);
        if (got == address(0) || got != signer) revert BadSignature();
    }
}
