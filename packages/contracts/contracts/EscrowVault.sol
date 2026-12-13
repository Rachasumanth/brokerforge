// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/**
 * @title EscrowVault
 * @notice Holds Buyer commission and raw-idea purchase funds per projectId in USDC (or native ETH)
 *         and distributes atomic multi-party payouts (ideator, workers[], platformTreasury)
 *         upon authorized brokerSigner/owner settlement, or refunds the buyer prior to settlement.
 */
contract EscrowVault is Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint16 public constant MAX_BPS = 10_000;
    uint256 public constant MAX_WORKERS = 50;

    enum PaymentAsset {
        USDC,
        NATIVE_ETH
    }

    enum EscrowStatus {
        NONE,
        FUNDED,
        RELEASED,
        REFUNDED
    }

    struct EscrowRecord {
        bytes32 projectId;
        address buyer;
        PaymentAsset asset;
        uint256 totalAmount;
        uint256 fundedAt;
        uint256 settledAt;
        EscrowStatus status;
    }

    struct BpsSplit {
        address recipient;
        uint16 bps;
    }

    struct AmountSplit {
        address recipient;
        uint256 amount;
    }

    IERC20 public immutable usdc;
    address public brokerSigner;
    address public platformTreasury;

    mapping(bytes32 => EscrowRecord) private _escrows;

    error ZeroAddress();
    error InvalidProjectId();
    error InvalidAmount();
    error EscrowAlreadyExists(bytes32 projectId);
    error EscrowNotFunded(bytes32 projectId, EscrowStatus currentStatus);
    error UnauthorizedCaller(address caller);
    error TooManyWorkers(uint256 count);
    error InvalidSplitBps(uint256 totalBps);
    error InvalidSplitSum(uint256 expected, uint256 actual);
    error AssetMismatch(PaymentAsset expected, PaymentAsset actual);
    error NativeTransferFailed(address recipient, uint256 amount);

    event EscrowFunded(
        bytes32 indexed projectId,
        address indexed buyer,
        PaymentAsset asset,
        uint256 amount,
        uint256 totalLocked,
        uint256 fundedAt
    );

    event EscrowReleased(
        bytes32 indexed projectId,
        address indexed buyer,
        PaymentAsset asset,
        uint256 totalAmount,
        address indexed ideator,
        uint256 ideatorAmount,
        address[] workerRecipients,
        uint256[] workerAmounts,
        address platformTreasury,
        uint256 treasuryAmount,
        uint256 releasedAt
    );

    event EscrowRefunded(
        bytes32 indexed projectId,
        address indexed buyer,
        PaymentAsset asset,
        uint256 amount,
        string reason,
        uint256 refundedAt
    );

    event BrokerSignerUpdated(address indexed previousSigner, address indexed newSigner);
    event PlatformTreasuryUpdated(address indexed previousTreasury, address indexed newTreasury);

    modifier onlyBrokerOrOwner() {
        if (msg.sender != brokerSigner && msg.sender != owner()) {
            revert UnauthorizedCaller(msg.sender);
        }
        _;
    }

    constructor(
        address usdcAddress,
        address brokerSignerAddress,
        address treasuryAddress
    ) Ownable(msg.sender) {
        if (
            usdcAddress == address(0) ||
            brokerSignerAddress == address(0) ||
            treasuryAddress == address(0)
        ) {
            revert ZeroAddress();
        }
        usdc = IERC20(usdcAddress);
        brokerSigner = brokerSignerAddress;
        platformTreasury = treasuryAddress;
    }

    /**
     * @notice Deterministic helper to map a string project ID (e.g. UUID) to bytes32.
     */
    function computeProjectId(string calldata projectSlug) external pure returns (bytes32) {
        return keccak256(abi.encodePacked(projectSlug));
    }

    function getEscrow(bytes32 projectId) external view returns (EscrowRecord memory) {
        return _escrows[projectId];
    }

    function setBrokerSigner(address newBrokerSigner) external onlyOwner {
        if (newBrokerSigner == address(0)) revert ZeroAddress();
        address previous = brokerSigner;
        brokerSigner = newBrokerSigner;
        emit BrokerSignerUpdated(previous, newBrokerSigner);
    }

    function setPlatformTreasury(address newTreasury) external onlyOwner {
        if (newTreasury == address(0)) revert ZeroAddress();
        address previous = platformTreasury;
        platformTreasury = newTreasury;
        emit PlatformTreasuryUpdated(previous, newTreasury);
    }

    /**
     * @notice Buyer locks USDC into escrow for a new projectId.
     */
    function fundEscrowUSDC(bytes32 projectId, uint256 amount) external nonReentrant {
        _createEscrow(projectId, msg.sender, PaymentAsset.USDC, amount);
        usdc.safeTransferFrom(msg.sender, address(this), amount);
    }

    /**
     * @notice Authorized broker/owner funds USDC escrow on behalf of a buyer wallet.
     */
    function fundEscrowUSDCFor(
        bytes32 projectId,
        address buyer,
        uint256 amount
    ) external onlyBrokerOrOwner nonReentrant {
        _createEscrow(projectId, buyer, PaymentAsset.USDC, amount);
        usdc.safeTransferFrom(msg.sender, address(this), amount);
    }

    /**
     * @notice Top up an existing FUNDED USDC escrow for additional milestone budget.
     */
    function topUpEscrowUSDC(bytes32 projectId, uint256 amount) external nonReentrant {
        if (amount == 0) revert InvalidAmount();
        EscrowRecord storage record = _escrows[projectId];
        if (record.status != EscrowStatus.FUNDED) {
            revert EscrowNotFunded(projectId, record.status);
        }
        if (record.asset != PaymentAsset.USDC) {
            revert AssetMismatch(record.asset, PaymentAsset.USDC);
        }
        if (
            msg.sender != record.buyer &&
            msg.sender != brokerSigner &&
            msg.sender != owner()
        ) {
            revert UnauthorizedCaller(msg.sender);
        }

        record.totalAmount += amount;
        usdc.safeTransferFrom(msg.sender, address(this), amount);

        emit EscrowFunded(
            projectId,
            record.buyer,
            PaymentAsset.USDC,
            amount,
            record.totalAmount,
            block.timestamp
        );
    }

    /**
     * @notice Optional native ETH escrow lock for a new projectId.
     */
    function fundEscrowNative(bytes32 projectId) external payable nonReentrant {
        _createEscrow(projectId, msg.sender, PaymentAsset.NATIVE_ETH, msg.value);
    }

    /**
     * @notice Atomically release escrowed funds using basis-point (10,000 = 100%) splits.
     *         Any rounding remainder is folded into treasury (if treasuryBps > 0), ideator, or first paid worker
     *         so zero dust remains locked in the vault.
     */
    function releaseEscrowByBps(
        bytes32 projectId,
        address ideator,
        uint16 ideatorBps,
        BpsSplit[] calldata workers,
        uint16 treasuryBps
    ) external onlyBrokerOrOwner nonReentrant {
        EscrowRecord storage record = _escrows[projectId];
        if (record.status != EscrowStatus.FUNDED) {
            revert EscrowNotFunded(projectId, record.status);
        }
        if (workers.length > MAX_WORKERS) {
            revert TooManyWorkers(workers.length);
        }

        uint256 totalBps = uint256(ideatorBps) + uint256(treasuryBps);
        for (uint256 i = 0; i < workers.length; i++) {
            totalBps += workers[i].bps;
        }
        if (totalBps != MAX_BPS) {
            revert InvalidSplitBps(totalBps);
        }

        if (ideatorBps > 0 && ideator == address(0)) revert ZeroAddress();
        if (treasuryBps > 0 && platformTreasury == address(0)) revert ZeroAddress();

        uint256 totalAmount = record.totalAmount;
        uint256 ideatorAmount = (totalAmount * ideatorBps) / MAX_BPS;
        uint256 distributed = ideatorAmount;

        address[] memory workerRecipients = new address[](workers.length);
        uint256[] memory workerAmounts = new uint256[](workers.length);
        uint256 firstPaidWorkerIdx = type(uint256).max;

        for (uint256 i = 0; i < workers.length; i++) {
            workerRecipients[i] = workers[i].recipient;
            if (workers[i].bps > 0) {
                if (workers[i].recipient == address(0)) revert ZeroAddress();
                if (firstPaidWorkerIdx == type(uint256).max) {
                    firstPaidWorkerIdx = i;
                }
                uint256 wAmount = (totalAmount * workers[i].bps) / MAX_BPS;
                workerAmounts[i] = wAmount;
                distributed += wAmount;
            }
        }

        uint256 remainder = totalAmount - distributed;
        uint256 treasuryAmount = 0;
        if (treasuryBps > 0) {
            treasuryAmount = remainder;
        } else if (remainder > 0) {
            if (ideatorBps > 0) {
                ideatorAmount += remainder;
            } else if (firstPaidWorkerIdx != type(uint256).max) {
                workerAmounts[firstPaidWorkerIdx] += remainder;
            }
        }

        _finalizeAndDisburse(
            projectId,
            ideator,
            ideatorAmount,
            workerRecipients,
            workerAmounts,
            treasuryAmount
        );
    }

    /**
     * @notice Atomically release escrowed funds using explicit token/wei amounts summing to totalAmount.
     */
    function releaseEscrowByAmounts(
        bytes32 projectId,
        address ideator,
        uint256 ideatorAmount,
        AmountSplit[] calldata workers,
        uint256 treasuryAmount
    ) external onlyBrokerOrOwner nonReentrant {
        EscrowRecord storage record = _escrows[projectId];
        if (record.status != EscrowStatus.FUNDED) {
            revert EscrowNotFunded(projectId, record.status);
        }
        if (workers.length > MAX_WORKERS) {
            revert TooManyWorkers(workers.length);
        }

        if (ideatorAmount > 0 && ideator == address(0)) revert ZeroAddress();
        if (treasuryAmount > 0 && platformTreasury == address(0)) revert ZeroAddress();

        uint256 actualSum = ideatorAmount + treasuryAmount;
        address[] memory workerRecipients = new address[](workers.length);
        uint256[] memory workerAmounts = new uint256[](workers.length);

        for (uint256 i = 0; i < workers.length; i++) {
            workerRecipients[i] = workers[i].recipient;
            workerAmounts[i] = workers[i].amount;
            if (workers[i].amount > 0) {
                if (workers[i].recipient == address(0)) revert ZeroAddress();
                actualSum += workers[i].amount;
            }
        }

        if (actualSum != record.totalAmount) {
            revert InvalidSplitSum(record.totalAmount, actualSum);
        }

        _finalizeAndDisburse(
            projectId,
            ideator,
            ideatorAmount,
            workerRecipients,
            workerAmounts,
            treasuryAmount
        );
    }

    /**
     * @notice Cancels an unsettled escrow and returns 100% of locked funds to the Buyer.
     *         Cannot be called once the escrow has been released or already refunded.
     */
    function refundEscrow(
        bytes32 projectId,
        string calldata reason
    ) external onlyBrokerOrOwner nonReentrant {
        EscrowRecord storage record = _escrows[projectId];
        if (record.status != EscrowStatus.FUNDED) {
            revert EscrowNotFunded(projectId, record.status);
        }

        record.status = EscrowStatus.REFUNDED;
        record.settledAt = block.timestamp;

        uint256 amount = record.totalAmount;
        address buyer = record.buyer;
        PaymentAsset asset = record.asset;

        _payout(asset, buyer, amount);

        emit EscrowRefunded(projectId, buyer, asset, amount, reason, block.timestamp);
    }

    function _createEscrow(
        bytes32 projectId,
        address buyer,
        PaymentAsset asset,
        uint256 amount
    ) internal {
        if (projectId == bytes32(0)) revert InvalidProjectId();
        if (buyer == address(0)) revert ZeroAddress();
        if (amount == 0) revert InvalidAmount();

        EscrowRecord storage existing = _escrows[projectId];
        if (existing.status != EscrowStatus.NONE) {
            revert EscrowAlreadyExists(projectId);
        }

        _escrows[projectId] = EscrowRecord({
            projectId: projectId,
            buyer: buyer,
            asset: asset,
            totalAmount: amount,
            fundedAt: block.timestamp,
            settledAt: 0,
            status: EscrowStatus.FUNDED
        });

        emit EscrowFunded(projectId, buyer, asset, amount, amount, block.timestamp);
    }

    function _finalizeAndDisburse(
        bytes32 projectId,
        address ideator,
        uint256 ideatorAmount,
        address[] memory workerRecipients,
        uint256[] memory workerAmounts,
        uint256 treasuryAmount
    ) internal {
        EscrowRecord storage record = _escrows[projectId];
        record.status = EscrowStatus.RELEASED;
        record.settledAt = block.timestamp;

        PaymentAsset asset = record.asset;

        if (ideatorAmount > 0) {
            _payout(asset, ideator, ideatorAmount);
        }

        for (uint256 i = 0; i < workerRecipients.length; i++) {
            if (workerAmounts[i] > 0) {
                _payout(asset, workerRecipients[i], workerAmounts[i]);
            }
        }

        if (treasuryAmount > 0) {
            _payout(asset, platformTreasury, treasuryAmount);
        }

        emit EscrowReleased(
            projectId,
            record.buyer,
            asset,
            record.totalAmount,
            ideator,
            ideatorAmount,
            workerRecipients,
            workerAmounts,
            platformTreasury,
            treasuryAmount,
            block.timestamp
        );
    }

    function _payout(PaymentAsset asset, address recipient, uint256 amount) internal {
        if (asset == PaymentAsset.USDC) {
            usdc.safeTransfer(recipient, amount);
        } else {
            (bool ok, ) = payable(recipient).call{value: amount}("");
            if (!ok) revert NativeTransferFailed(recipient, amount);
        }
    }
}
