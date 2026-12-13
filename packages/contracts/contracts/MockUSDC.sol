// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/**
 * @title MockUSDC
 * @notice 6-decimal test USD Coin ERC-20 for BrokerForge local EVM and Base Sepolia demos.
 */
contract MockUSDC is ERC20, Ownable {
    uint256 public constant MAX_FAUCET_AMOUNT = 1_000_000 * 10 ** 6;
    uint256 public constant DEFAULT_FAUCET_AMOUNT = 10_000 * 10 ** 6;

    error ZeroAddress();
    error InvalidFaucetAmount(uint256 amount);

    event FaucetMinted(address indexed recipient, uint256 amount);

    constructor() ERC20("Mock USD Coin", "USDC") Ownable(msg.sender) {
        _mint(msg.sender, 10_000_000 * 10 ** 6);
    }

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    /**
     * @notice Unrestricted owner mint for test setups and liquidity seeding.
     */
    function mint(address to, uint256 amount) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert InvalidFaucetAmount(amount);
        _mint(to, amount);
    }

    /**
     * @notice Public testnet/local faucet capped at 1,000,000 USDC per call.
     */
    function faucet(address to, uint256 amount) external {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0 || amount > MAX_FAUCET_AMOUNT) revert InvalidFaucetAmount(amount);
        _mint(to, amount);
        emit FaucetMinted(to, amount);
    }

    /**
     * @notice Convenience faucet minting 10,000 USDC to msg.sender.
     */
    function claimFaucet() external {
        _mint(msg.sender, DEFAULT_FAUCET_AMOUNT);
        emit FaucetMinted(msg.sender, DEFAULT_FAUCET_AMOUNT);
    }
}
