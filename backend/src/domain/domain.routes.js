const express = require("express");
const authenticate = require("../middleware/auth.middleware");
const controller = require("./domain.controller");

const router = express.Router();

const customDomainsDisabled = (_req, res) => {
  return res.status(410).json({
    success: false,
    message:
      "Custom domains are temporarily disabled. Please use a default or custom subdomain.",
  });
};

router.use(authenticate);

router.post("/assign", controller.assign);
router.get("/:projectId", controller.getDomains);
router.post("/:projectId/custom", customDomainsDisabled);
router.delete("/:projectId/custom/:domainId", controller.deleteCustomDomain);
router.post("/:projectId/custom/:domainId/verify", customDomainsDisabled);

module.exports = router;
