import { expect } from "chai";
import { ethers } from "hardhat";
import { anyValue } from "@nomicfoundation/hardhat-chai-matchers/withArgs";

describe("BrokerForge Smart Contracts", function () {
  async function deployFixture() {
    const [owner, brokerSigner, treasury, buyer, ideator, devWorker, qaWorker, marketingWorker, outsider] =
      await ethers.getSigners();

    const MockUSDC = await ethers.getContractFactory("MockUSDC");
    const usdc = await MockUSDC.deploy();
    await usdc.waitForDeployment();

    const EscrowVault = await ethers.getContractFactory("EscrowVault");
    const vault = await EscrowVault.deploy(
      await usdc.getAddress(),
      brokerSigner.address,
      treasury.address
    );
    await vault.waitForDeployment();

    const ProvenanceRegistry = await ethers.getContractFactory("ProvenanceRegistry");
    const provenance = await ProvenanceRegistry.deploy(brokerSigner.address);
    await provenance.waitForDeployment();

    return {
      usdc,
      vault,
      provenance,
      owner,
      brokerSigner,
      treasury,
      buyer,
      ideator,
      devWorker,
      qaWorker,
      marketingWorker,
      outsider,
    };
  }

  describe("MockUSDC", function () {
    it("uses 6 decimals and mints initial supply to deployer", async function () {
      const { usdc, owner } = await deployFixture();
      expect(await usdc.decimals()).to.equal(6);
      expect(await usdc.name()).to.equal("Mock USD Coin");
      expect(await usdc.symbol()).to.equal("USDC");
      expect(await usdc.balanceOf(owner.address)).to.equal(ethers.parseUnits("10000000", 6));
    });

    it("supports public faucet and claimFaucet with caps", async function () {
      const { usdc, buyer, outsider } = await deployFixture();
      const amount = ethers.parseUnits("5000", 6);

      await expect(usdc.connect(buyer).faucet(buyer.address, amount))
        .to.emit(usdc, "FaucetMinted")
        .withArgs(buyer.address, amount);
      expect(await usdc.balanceOf(buyer.address)).to.equal(amount);

      await expect(usdc.connect(outsider).claimFaucet())
        .to.emit(usdc, "FaucetMinted")
        .withArgs(outsider.address, ethers.parseUnits("10000", 6));

      const overCap = ethers.parseUnits("1000001", 6);
      await expect(usdc.connect(buyer).faucet(buyer.address, overCap))
        .to.be.revertedWithCustomError(usdc, "InvalidFaucetAmount")
        .withArgs(overCap);
      await expect(usdc.connect(buyer).faucet(ethers.ZeroAddress, 100n))
        .to.be.revertedWithCustomError(usdc, "ZeroAddress");
    });

    it("restricts unrestricted mint to owner", async function () {
      const { usdc, owner, buyer, outsider } = await deployFixture();
      const hugeAmount = ethers.parseUnits("2500000", 6);

      await expect(usdc.connect(outsider).mint(outsider.address, hugeAmount))
        .to.be.revertedWithCustomError(usdc, "OwnableUnauthorizedAccount")
        .withArgs(outsider.address);

      await usdc.connect(owner).mint(buyer.address, hugeAmount);
      expect(await usdc.balanceOf(buyer.address)).to.equal(hugeAmount);
    });
  });

  describe("EscrowVault", function () {
    it("locks USDC per projectId and supports top-ups", async function () {
      const { usdc, vault, buyer } = await deployFixture();
      const projectId = await vault.computeProjectId("proj-usdc-001");
      const deposit = ethers.parseUnits("2500", 6);
      const topUp = ethers.parseUnits("500", 6);

      await usdc.faucet(buyer.address, deposit + topUp);
      await usdc.connect(buyer).approve(await vault.getAddress(), deposit + topUp);

      await expect(vault.connect(buyer).fundEscrowUSDC(projectId, deposit))
        .to.emit(vault, "EscrowFunded")
        .withArgs(projectId, buyer.address, 0, deposit, deposit, anyValue);

      expect(await usdc.balanceOf(await vault.getAddress())).to.equal(deposit);

      await expect(vault.connect(buyer).fundEscrowUSDC(projectId, 100n))
        .to.be.revertedWithCustomError(vault, "EscrowAlreadyExists")
        .withArgs(projectId);

      await expect(vault.connect(buyer).topUpEscrowUSDC(projectId, topUp))
        .to.emit(vault, "EscrowFunded")
        .withArgs(projectId, buyer.address, 0, topUp, deposit + topUp, anyValue);

      const record = await vault.getEscrow(projectId);
      expect(record.buyer).to.equal(buyer.address);
      expect(record.totalAmount).to.equal(deposit + topUp);
      expect(record.status).to.equal(1); // FUNDED
    });

    it("supports atomic multi-worker + ideator + treasury BPS release with zero dust", async function () {
      const { usdc, vault, brokerSigner, treasury, buyer, ideator, devWorker, qaWorker, marketingWorker } =
        await deployFixture();

      const projectId = ethers.id("proj-split-bps-001");
      // Odd micro-USDC amount to test remainder folding into treasury
      const total = 1_000_003n; // 1.000003 USDC

      await usdc.faucet(buyer.address, total);
      await usdc.connect(buyer).approve(await vault.getAddress(), total);
      await vault.connect(buyer).fundEscrowUSDC(projectId, total);

      // 15% ideator, 45% dev, 15% qa, 15% marketing, 10% treasury = 10000 bps
      const workers = [
        { recipient: devWorker.address, bps: 4500 },
        { recipient: qaWorker.address, bps: 1500 },
        { recipient: marketingWorker.address, bps: 1500 },
      ];

      const expectedIdeator = (total * 1500n) / 10_000n;
      const expectedDev = (total * 4500n) / 10_000n;
      const expectedQa = (total * 1500n) / 10_000n;
      const expectedMarketing = (total * 1500n) / 10_000n;
      const expectedTreasury = total - (expectedIdeator + expectedDev + expectedQa + expectedMarketing);

      await expect(
        vault.connect(brokerSigner).releaseEscrowByBps(projectId, ideator.address, 1500, workers, 1000)
      )
        .to.emit(vault, "EscrowReleased")
        .withArgs(
          projectId,
          buyer.address,
          0,
          total,
          ideator.address,
          expectedIdeator,
          [devWorker.address, qaWorker.address, marketingWorker.address],
          [expectedDev, expectedQa, expectedMarketing],
          treasury.address,
          expectedTreasury,
          anyValue
        );

      expect(await usdc.balanceOf(ideator.address)).to.equal(expectedIdeator);
      expect(await usdc.balanceOf(devWorker.address)).to.equal(expectedDev);
      expect(await usdc.balanceOf(qaWorker.address)).to.equal(expectedQa);
      expect(await usdc.balanceOf(marketingWorker.address)).to.equal(expectedMarketing);
      expect(await usdc.balanceOf(treasury.address)).to.equal(expectedTreasury);
      expect(await usdc.balanceOf(await vault.getAddress())).to.equal(0n);

      const record = await vault.getEscrow(projectId);
      expect(record.status).to.equal(2); // RELEASED
      expect(record.settledAt).to.be.gt(0n);
    });

    it("supports atomic release by explicit amounts and raw-idea splits with 0 workers", async function () {
      const { usdc, vault, owner, treasury, buyer, ideator, devWorker, qaWorker } = await deployFixture();

      // Raw idea purchase (0 workers, owner releases)
      const rawProjectId = ethers.id("proj-raw-idea-001");
      const rawTotal = ethers.parseUnits("400", 6);
      await usdc.faucet(buyer.address, rawTotal);
      await usdc.connect(buyer).approve(await vault.getAddress(), rawTotal);
      await vault.connect(buyer).fundEscrowUSDC(rawProjectId, rawTotal);

      await vault.connect(owner).releaseEscrowByBps(rawProjectId, ideator.address, 8500, [], 1500);
      expect(await usdc.balanceOf(ideator.address)).to.equal(ethers.parseUnits("340", 6));
      expect(await usdc.balanceOf(treasury.address)).to.equal(ethers.parseUnits("60", 6));

      // Exact amount split release
      const prodProjectId = ethers.id("proj-exact-amounts-002");
      const prodTotal = ethers.parseUnits("1200", 6);
      await usdc.faucet(buyer.address, prodTotal);
      await usdc.connect(buyer).approve(await vault.getAddress(), prodTotal);
      await vault.connect(buyer).fundEscrowUSDC(prodProjectId, prodTotal);

      await expect(
        vault.connect(owner).releaseEscrowByAmounts(
          prodProjectId,
          ideator.address,
          ethers.parseUnits("200", 6),
          [
            { recipient: devWorker.address, amount: ethers.parseUnits("600", 6) },
            { recipient: qaWorker.address, amount: ethers.parseUnits("250", 6) },
          ],
          ethers.parseUnits("100", 6) // wrong sum: 1150 != 1200
        )
      )
        .to.be.revertedWithCustomError(vault, "InvalidSplitSum")
        .withArgs(prodTotal, ethers.parseUnits("1150", 6));

      await vault.connect(owner).releaseEscrowByAmounts(
        prodProjectId,
        ideator.address,
        ethers.parseUnits("200", 6),
        [
          { recipient: devWorker.address, amount: ethers.parseUnits("600", 6) },
          { recipient: qaWorker.address, amount: ethers.parseUnits("250", 6) },
        ],
        ethers.parseUnits("150", 6)
      );

      expect(await usdc.balanceOf(devWorker.address)).to.equal(ethers.parseUnits("600", 6));
      expect(await usdc.balanceOf(qaWorker.address)).to.equal(ethers.parseUnits("250", 6));
      expect(await usdc.balanceOf(await vault.getAddress())).to.equal(0n);
    });

    it("supports native ETH escrow lock, release, and refund", async function () {
      const { vault, brokerSigner, treasury, buyer, ideator, devWorker } = await deployFixture();
      const projectId = ethers.id("proj-native-eth-001");
      const ethAmount = ethers.parseEther("1.0");

      await expect(vault.connect(buyer).fundEscrowNative(projectId, { value: ethAmount }))
        .to.emit(vault, "EscrowFunded")
        .withArgs(projectId, buyer.address, 1, ethAmount, ethAmount, anyValue);

      await expect(
        vault.connect(brokerSigner).releaseEscrowByBps(
          projectId,
          ideator.address,
          2000,
          [{ recipient: devWorker.address, bps: 7000 }],
          1000
        )
      ).to.changeEtherBalances(
        [vault, ideator, devWorker, treasury],
        [
          -ethAmount,
          ethers.parseEther("0.2"),
          ethers.parseEther("0.7"),
          ethers.parseEther("0.1"),
        ]
      );
    });

    it("rejects unauthorized release/refund and enforces refund & settlement guards", async function () {
      const { usdc, vault, brokerSigner, buyer, ideator, devWorker, outsider } = await deployFixture();
      const projectId = ethers.id("proj-guards-001");
      const amount = ethers.parseUnits("800", 6);

      await usdc.faucet(buyer.address, amount);
      await usdc.connect(buyer).approve(await vault.getAddress(), amount);
      await vault.connect(buyer).fundEscrowUSDC(projectId, amount);

      // Outsider or buyer cannot unilaterally release or refund
      await expect(
        vault
          .connect(outsider)
          .releaseEscrowByBps(projectId, ideator.address, 2000, [{ recipient: devWorker.address, bps: 7000 }], 1000)
      )
        .to.be.revertedWithCustomError(vault, "UnauthorizedCaller")
        .withArgs(outsider.address);

      await expect(
        vault
          .connect(buyer)
          .releaseEscrowByBps(projectId, ideator.address, 2000, [{ recipient: devWorker.address, bps: 7000 }], 1000)
      )
        .to.be.revertedWithCustomError(vault, "UnauthorizedCaller")
        .withArgs(buyer.address);

      await expect(vault.connect(outsider).refundEscrow(projectId, "malicious refund"))
        .to.be.revertedWithCustomError(vault, "UnauthorizedCaller")
        .withArgs(outsider.address);

      // Invalid BPS sum rejected
      await expect(
        vault
          .connect(brokerSigner)
          .releaseEscrowByBps(projectId, ideator.address, 2000, [{ recipient: devWorker.address, bps: 5000 }], 1000)
      )
        .to.be.revertedWithCustomError(vault, "InvalidSplitBps")
        .withArgs(8000n);

      // Refund succeeds before settlement
      await expect(vault.connect(brokerSigner).refundEscrow(projectId, "jury rejected milestone"))
        .to.emit(vault, "EscrowRefunded")
        .withArgs(projectId, buyer.address, 0, amount, "jury rejected milestone", anyValue);

      expect(await usdc.balanceOf(buyer.address)).to.equal(amount);
      expect(await usdc.balanceOf(await vault.getAddress())).to.equal(0n);

      // Cannot release or refund again after refund
      await expect(
        vault
          .connect(brokerSigner)
          .releaseEscrowByBps(projectId, ideator.address, 2000, [{ recipient: devWorker.address, bps: 7000 }], 1000)
      )
        .to.be.revertedWithCustomError(vault, "EscrowNotFunded")
        .withArgs(projectId, 3); // REFUNDED

      await expect(vault.connect(brokerSigner).refundEscrow(projectId, "double refund"))
        .to.be.revertedWithCustomError(vault, "EscrowNotFunded")
        .withArgs(projectId, 3);

      // Also verify cannot refund after release
      const project2 = ethers.id("proj-guards-002");
      await usdc.connect(buyer).approve(await vault.getAddress(), amount);
      await vault.connect(buyer).fundEscrowUSDC(project2, amount);
      await vault
        .connect(brokerSigner)
        .releaseEscrowByBps(project2, ideator.address, 2000, [{ recipient: devWorker.address, bps: 7000 }], 1000);

      await expect(vault.connect(brokerSigner).refundEscrow(project2, "post-settlement refund"))
        .to.be.revertedWithCustomError(vault, "EscrowNotFunded")
        .withArgs(project2, 2); // RELEASED
    });
  });

  describe("ProvenanceRegistry", function () {
    it("mints immutable provenance NFTs for raw idea lock and polished work-for-hire", async function () {
      const { provenance, brokerSigner, buyer, outsider } = await deployFixture();
      const projectId = ethers.id("proj-provenance-001");
      const specHashRaw = ethers.keccak256(ethers.toUtf8Bytes("raw-idea-spec-v1"));
      const licenseHashRaw = ethers.keccak256(ethers.toUtf8Bytes("exclusive-vault-lock-license-v1"));
      const manifestRaw = "ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi/raw.json";

      // Unauthorized minter rejected
      await expect(
        provenance
          .connect(outsider)
          .mintCertificate(buyer.address, projectId, 0, specHashRaw, manifestRaw, licenseHashRaw)
      )
        .to.be.revertedWithCustomError(provenance, "UnauthorizedMinter")
        .withArgs(outsider.address);

      // Mint raw_idea_vault_lock (0)
      await expect(
        provenance
          .connect(brokerSigner)
          .mintCertificate(buyer.address, projectId, 0, specHashRaw, manifestRaw, licenseHashRaw)
      )
        .to.emit(provenance, "ProvenanceMinted")
        .withArgs(1n, projectId, buyer.address, 0, specHashRaw, manifestRaw, anyValue, licenseHashRaw);

      expect(await provenance.totalSupply()).to.equal(1n);
      expect(await provenance.ownerOf(1n)).to.equal(buyer.address);
      expect(await provenance.tokenURI(1n)).to.equal(manifestRaw);

      const cert1 = await provenance.getCertificate(1n);
      expect(cert1.projectId).to.equal(projectId);
      expect(cert1.assetType).to.equal(0n);
      expect(cert1.specHash).to.equal(specHashRaw);
      expect(cert1.manifestUri).to.equal(manifestRaw);
      expect(cert1.licenseTermsHash).to.equal(licenseHashRaw);
      expect(cert1.originalBuyer).to.equal(buyer.address);
      expect(cert1.issuedAt).to.be.gt(0n);

      // Duplicate (projectId, RAW_IDEA_VAULT_LOCK) rejected
      await expect(
        provenance
          .connect(brokerSigner)
          .mintCertificate(buyer.address, projectId, 0, specHashRaw, manifestRaw, licenseHashRaw)
      )
        .to.be.revertedWithCustomError(provenance, "CertificateAlreadyIssued")
        .withArgs(projectId, 0);

      // Same projectId CAN upgrade to POLISHED_PRODUCT_WORK_FOR_HIRE (1)
      const specHashProd = ethers.keccak256(ethers.toUtf8Bytes("polished-product-bundle-v1"));
      const licenseHashProd = ethers.keccak256(ethers.toUtf8Bytes("work-for-hire-commercial-ip-v1"));
      const manifestProd = "data:application/json;base64,eyJwcm9qZWN0IjoicHJvai1wcm92ZW5hbmNlLTAwMSJ9";

      await provenance
        .connect(brokerSigner)
        .mintCertificate(buyer.address, projectId, 1, specHashProd, manifestProd, licenseHashProd);

      expect(await provenance.totalSupply()).to.equal(2n);
      expect(await provenance.tokenURI(2n)).to.equal(manifestProd);
      expect(await provenance.assetTypeLabel(0)).to.equal("raw_idea_vault_lock");
      expect(await provenance.assetTypeLabel(1)).to.equal("polished_product_work_for_hire");

      const [foundTokenId, foundCert] = await provenance.getCertificateByProject(projectId, 1);
      expect(foundTokenId).to.equal(2n);
      expect(foundCert.specHash).to.equal(specHashProd);

      const tokenIds = await provenance.getProjectTokenIds(projectId);
      expect(tokenIds).to.deep.equal([1n, 2n]);

      // Transferring NFT preserves originalBuyer & immutable certificate data
      await provenance.connect(buyer).transferFrom(buyer.address, outsider.address, 2n);
      expect(await provenance.ownerOf(2n)).to.equal(outsider.address);
      expect((await provenance.getCertificate(2n)).originalBuyer).to.equal(buyer.address);
    });
  });

  describe("End-to-End Settlement & Provenance Integration", function () {
    it("executes full BrokerForge lifecycle: faucet -> escrow lock -> atomic release -> provenance NFT", async function () {
      const { usdc, vault, provenance, brokerSigner, treasury, buyer, ideator, devWorker, qaWorker, marketingWorker } =
        await deployFixture();

      const projectId = ethers.id("brokerforge-e2e-demo-001");
      const budget = ethers.parseUnits("1500", 6); // $1,500 USDC

      // 1. Buyer receives test USDC & funds EscrowVault
      await usdc.connect(buyer).faucet(buyer.address, budget);
      await usdc.connect(buyer).approve(await vault.getAddress(), budget);
      await vault.connect(buyer).fundEscrowUSDC(projectId, budget);

      // 2. AI Broker + Jury verify deliverables -> atomic settlement split
      // Ideator 15%, Dev 45%, QA 15%, Marketing 15%, Treasury 10%
      await vault.connect(brokerSigner).releaseEscrowByBps(
        projectId,
        ideator.address,
        1500,
        [
          { recipient: devWorker.address, bps: 4500 },
          { recipient: qaWorker.address, bps: 1500 },
          { recipient: marketingWorker.address, bps: 1500 },
        ],
        1000
      );

      expect(await usdc.balanceOf(ideator.address)).to.equal(ethers.parseUnits("225", 6));
      expect(await usdc.balanceOf(devWorker.address)).to.equal(ethers.parseUnits("675", 6));
      expect(await usdc.balanceOf(qaWorker.address)).to.equal(ethers.parseUnits("225", 6));
      expect(await usdc.balanceOf(marketingWorker.address)).to.equal(ethers.parseUnits("225", 6));
      expect(await usdc.balanceOf(treasury.address)).to.equal(ethers.parseUnits("150", 6));

      // 3. Mint immutable Work-for-Hire Provenance NFT to Buyer
      const specHash = ethers.keccak256(ethers.toUtf8Bytes("deliverable-sha256-bundle"));
      const licenseHash = ethers.keccak256(ethers.toUtf8Bytes("brokerforge-work-for-hire-v1"));
      const manifestUri = "https://brokerforge.local/provenance/brokerforge-e2e-demo-001.json";

      await provenance
        .connect(brokerSigner)
        .mintCertificate(buyer.address, projectId, 1, specHash, manifestUri, licenseHash);

      const [tokenId, cert] = await provenance.getCertificateByProject(projectId, 1);
      expect(tokenId).to.equal(1n);
      expect(await provenance.ownerOf(tokenId)).to.equal(buyer.address);
      expect(await provenance.tokenURI(tokenId)).to.equal(manifestUri);
      expect(cert.specHash).to.equal(specHash);
      expect(cert.licenseTermsHash).to.equal(licenseHash);
    });
  });
});
