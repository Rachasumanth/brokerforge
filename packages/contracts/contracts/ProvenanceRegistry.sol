// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/**
 * @title ProvenanceRegistry
 * @notice ERC-721 IP & License Provenance Registry for BrokerForge purchases.
 *         Mints immutable provenance certificates to the Buyer distinguishing
 *         `raw_idea_vault_lock` vs `polished_product_work_for_hire`.
 */
contract ProvenanceRegistry is ERC721, Ownable {
    enum AssetType {
        RAW_IDEA_VAULT_LOCK,
        POLISHED_PRODUCT_WORK_FOR_HIRE
    }

    struct ProvenanceCertificate {
        bytes32 projectId;
        AssetType assetType;
        bytes32 specHash;
        string manifestUri;
        uint64 issuedAt;
        bytes32 licenseTermsHash;
        address originalBuyer;
    }

    address public brokerSigner;
    uint256 private _nextTokenId = 1;

    mapping(uint256 => ProvenanceCertificate) private _certificates;
    mapping(bytes32 => mapping(AssetType => uint256)) public tokenByProjectAndType;
    mapping(bytes32 => uint256[]) private _projectTokenIds;

    error ZeroAddress();
    error InvalidProjectId();
    error InvalidSpecHash();
    error InvalidLicenseTermsHash();
    error EmptyManifestUri();
    error UnauthorizedMinter(address caller);
    error CertificateAlreadyIssued(bytes32 projectId, AssetType assetType);
    error CertificateNotFound(bytes32 projectId, AssetType assetType);

    event ProvenanceMinted(
        uint256 indexed tokenId,
        bytes32 indexed projectId,
        address indexed buyer,
        AssetType assetType,
        bytes32 specHash,
        string manifestUri,
        uint64 issuedAt,
        bytes32 licenseTermsHash
    );

    event BrokerSignerUpdated(address indexed previousSigner, address indexed newSigner);

    modifier onlyBrokerOrOwner() {
        if (msg.sender != brokerSigner && msg.sender != owner()) {
            revert UnauthorizedMinter(msg.sender);
        }
        _;
    }

    constructor(
        address brokerSignerAddress
    ) ERC721("BrokerForge Provenance Certificate", "BFPROV") Ownable(msg.sender) {
        if (brokerSignerAddress == address(0)) revert ZeroAddress();
        brokerSigner = brokerSignerAddress;
    }

    function setBrokerSigner(address newBrokerSigner) external onlyOwner {
        if (newBrokerSigner == address(0)) revert ZeroAddress();
        address previous = brokerSigner;
        brokerSigner = newBrokerSigner;
        emit BrokerSignerUpdated(previous, newBrokerSigner);
    }

    /**
     * @notice Mints an immutable provenance certificate NFT to `buyer`.
     */
    function mintCertificate(
        address buyer,
        bytes32 projectId,
        AssetType assetType,
        bytes32 specHash,
        string calldata manifestUri,
        bytes32 licenseTermsHash
    ) external onlyBrokerOrOwner returns (uint256 tokenId) {
        if (buyer == address(0)) revert ZeroAddress();
        if (projectId == bytes32(0)) revert InvalidProjectId();
        if (specHash == bytes32(0)) revert InvalidSpecHash();
        if (licenseTermsHash == bytes32(0)) revert InvalidLicenseTermsHash();
        if (bytes(manifestUri).length == 0) revert EmptyManifestUri();

        if (tokenByProjectAndType[projectId][assetType] != 0) {
            revert CertificateAlreadyIssued(projectId, assetType);
        }

        tokenId = _nextTokenId++;
        uint64 issuedAt = uint64(block.timestamp);

        _certificates[tokenId] = ProvenanceCertificate({
            projectId: projectId,
            assetType: assetType,
            specHash: specHash,
            manifestUri: manifestUri,
            issuedAt: issuedAt,
            licenseTermsHash: licenseTermsHash,
            originalBuyer: buyer
        });

        tokenByProjectAndType[projectId][assetType] = tokenId;
        _projectTokenIds[projectId].push(tokenId);

        _safeMint(buyer, tokenId);

        emit ProvenanceMinted(
            tokenId,
            projectId,
            buyer,
            assetType,
            specHash,
            manifestUri,
            issuedAt,
            licenseTermsHash
        );
    }

    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        _requireOwned(tokenId);
        return _certificates[tokenId].manifestUri;
    }

    function getCertificate(
        uint256 tokenId
    ) external view returns (ProvenanceCertificate memory) {
        _requireOwned(tokenId);
        return _certificates[tokenId];
    }

    function getCertificateByProject(
        bytes32 projectId,
        AssetType assetType
    ) external view returns (uint256 tokenId, ProvenanceCertificate memory certificate) {
        tokenId = tokenByProjectAndType[projectId][assetType];
        if (tokenId == 0) {
            revert CertificateNotFound(projectId, assetType);
        }
        certificate = _certificates[tokenId];
    }

    function getProjectTokenIds(bytes32 projectId) external view returns (uint256[] memory) {
        return _projectTokenIds[projectId];
    }

    function totalSupply() external view returns (uint256) {
        return _nextTokenId - 1;
    }

    function assetTypeLabel(AssetType assetType) external pure returns (string memory) {
        if (assetType == AssetType.RAW_IDEA_VAULT_LOCK) {
            return "raw_idea_vault_lock";
        }
        return "polished_product_work_for_hire";
    }
}
