// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @notice Test bond token for the demo on HSK testnet. It has no value and is minted by the operator only.
contract DLBond {
    string public constant name = "DeliveryLedger test bond token (no value)";
    string public constant symbol = "DLBOND";
    uint8 public constant decimals = 18;
    address public immutable operator;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    error NotOperator();
    error Insufficient();

    constructor() {
        operator = msg.sender;
    }

    function mint(address to, uint256 amount) external {
        if (msg.sender != operator) revert NotOperator();
        totalSupply += amount;
        balanceOf[to] += amount;
        emit Transfer(address(0), to, amount);
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        _move(msg.sender, to, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 a = allowance[from][msg.sender];
        if (a < amount) revert Insufficient();
        if (a != type(uint256).max) allowance[from][msg.sender] = a - amount;
        _move(from, to, amount);
        return true;
    }

    function _move(address from, address to, uint256 amount) private {
        if (balanceOf[from] < amount) revert Insufficient();
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        emit Transfer(from, to, amount);
    }
}

interface IBondToken {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

interface IDeliveryBoard {
    function orders(bytes32 orderId)
        external
        view
        returns (
            address seller,
            address buyer,
            bytes32 commitment,
            uint64 deliverBy,
            uint64 committedAt,
            uint64 deliveredAt,
            bytes32 ciphertextHash,
            bool revealed
        );
}

/// @notice Seller bond compensation for one case only: nothing posted on the DeliveryBoard by the deadline.
/// Trust boundary: the operator attests that a payment happened (registerCoverage), because the payment is on another
/// chain. Buyer, seller and deadline come from the board itself, and whether something was posted in time is decided
/// here from the board record alone. Nobody decides a claim by hand. This is not a refund of the payment.
contract SellerBond {
    IBondToken public immutable token;
    IDeliveryBoard public immutable board;
    address public immutable operator;
    /// @dev Deadline = deliverBy + grace, as in the ledger's rule version 3 when settlement + SLA <= deliverBy.
    uint64 public immutable grace;

    enum State { None, Covered, Claimed, Released }

    struct Coverage {
        address buyer;
        address seller;
        uint256 amount;
        bytes32 paymentRef;
        State state;
    }

    mapping(address => uint256) public bonded;
    mapping(address => uint256) public reserved;
    mapping(bytes32 => Coverage) public coverage;

    event Deposited(address indexed seller, address indexed from, uint256 amount);
    event Withdrawn(address indexed seller, uint256 amount);
    event CoverageRegistered(bytes32 indexed orderId, address indexed buyer, address indexed seller, uint256 amount, bytes32 paymentRef);
    event Claimed(bytes32 indexed orderId, address indexed buyer, uint256 amount);
    event Released(bytes32 indexed orderId);

    error NotOperator();
    error NotCommitted();
    error AlreadyCovered();
    error NotCovered();
    error BondTooSmall();
    error DeadlineNotPassed();
    error PostedInTime();
    error NotPostedInTime();
    error BadInput();

    constructor(IBondToken token_, IDeliveryBoard board_, uint64 grace_) {
        token = token_;
        board = board_;
        operator = msg.sender;
        grace = grace_;
    }

    function depositFor(address seller, uint256 amount) external {
        if (seller == address(0) || amount == 0) revert BadInput();
        bonded[seller] += amount;
        emit Deposited(seller, msg.sender, amount);
        if (!token.transferFrom(msg.sender, address(this), amount)) revert BadInput();
    }

    /// @notice A seller takes back what is not reserved for open coverage.
    function withdraw(uint256 amount) external {
        if (bonded[msg.sender] - reserved[msg.sender] < amount) revert BondTooSmall();
        bonded[msg.sender] -= amount;
        emit Withdrawn(msg.sender, amount);
        if (!token.transfer(msg.sender, amount)) revert BadInput();
    }

    /// @notice Operator only: an HSP payment for this order happened. Reserves `amount` of the seller's bond.
    function registerCoverage(bytes32 orderId, uint256 amount, bytes32 paymentRef) external {
        if (msg.sender != operator) revert NotOperator();
        if (amount == 0) revert BadInput();
        if (coverage[orderId].state != State.None) revert AlreadyCovered();
        (address seller, address buyer,,, uint64 committedAt,,,) = board.orders(orderId);
        if (committedAt == 0) revert NotCommitted();
        if (bonded[seller] - reserved[seller] < amount) revert BondTooSmall();
        reserved[seller] += amount;
        coverage[orderId] = Coverage(buyer, seller, amount, paymentRef, State.Covered);
        emit CoverageRegistered(orderId, buyer, seller, amount, paymentRef);
    }

    /// @notice Anyone: pays the reserved amount to the buyer if nothing was posted on the board by the deadline.
    function claim(bytes32 orderId) external {
        Coverage storage c = coverage[orderId];
        if (c.state != State.Covered) revert NotCovered();
        (,,, uint64 deliverBy,, uint64 deliveredAt,,) = board.orders(orderId);
        uint256 deadline = uint256(deliverBy) + grace;
        if (block.timestamp <= deadline) revert DeadlineNotPassed();
        if (deliveredAt != 0 && deliveredAt <= deadline) revert PostedInTime();
        c.state = State.Claimed;
        reserved[c.seller] -= c.amount;
        bonded[c.seller] -= c.amount;
        emit Claimed(orderId, c.buyer, c.amount);
        if (!token.transfer(c.buyer, c.amount)) revert BadInput();
    }

    /// @notice Anyone: frees the reservation once the board shows a post by the deadline.
    function release(bytes32 orderId) external {
        Coverage storage c = coverage[orderId];
        if (c.state != State.Covered) revert NotCovered();
        (,,, uint64 deliverBy,, uint64 deliveredAt,,) = board.orders(orderId);
        if (deliveredAt == 0 || deliveredAt > uint256(deliverBy) + grace) revert NotPostedInTime();
        c.state = State.Released;
        reserved[c.seller] -= c.amount;
        emit Released(orderId);
    }
}
