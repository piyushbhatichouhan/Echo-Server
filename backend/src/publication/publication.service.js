const projectService = require("../services/project.service");
const publicationRepository = require("./publication.repository");
const hostnameGenerator = require("./hostname.generator");
const routingService = require("../routing/routing.service");
const userRepository = require("../repositories/user.repository");
const { pool } = require("../config/database");

const getProjectListeningPort = async (projectId) => {
  const deploymentRes = await pool.query(
    `SELECT container_port, port FROM deployments WHERE project_id = $1 AND status = 'running' ORDER BY created_at DESC LIMIT 1`,
    [projectId],
  );
  if (process.env.NPM_FORWARD_MODE === "docker") {
    return Number(deploymentRes.rows[0]?.container_port) || 3000;
  }
  return (
    Number(deploymentRes.rows[0]?.port) ||
    Number(deploymentRes.rows[0]?.container_port) ||
    3000
  );
};

const getProjectRunningContainerName = async (projectId) => {
  try {
    const deploymentRes = await pool.query(
      `SELECT container_name FROM deployments WHERE project_id = $1 AND status = 'running' ORDER BY updated_at DESC, created_at DESC LIMIT 1`,
      [projectId],
    );
    return deploymentRes.rows[0]?.container_name || null;
  } catch {
    return null;
  }
};


/**
 * Checks if a requested custom subdomain is available for the given user.
 */
const checkCustomSubdomainAvailability = async (subdomain, userId, projectId = null) => {
  const user = await userRepository.getUserById(userId);

  if (!user) {
    const err = new Error("User not found.");
    err.status = 404;
    throw err;
  }

  const isOwner = Boolean(user.is_owner);
  const canCustom = Boolean(user.is_owner || user.can_custom_subdomain);

  if (!canCustom) {
    return {
      available: false,
      reason: "NOT_PERMITTED",
      message: "You do not have permission to claim custom subdomains. Contact the Super Admin for access.",
    };
  }

  const validation = await hostnameGenerator.validateCustomSubdomain(
    subdomain,
    isOwner,
    projectId,
  );

  return {
    available: validation.valid,
    subdomain: validation.subdomain,
    hostname: validation.hostname,
    message: validation.message,
    reason: validation.reason,
    isCurrent: Boolean(validation.isCurrent),
  };
};

const publishProject = async (projectId, ownerId, options = {}) => {
  await projectService.verifyProjectOwnership(projectId, ownerId);

  let publication = await publicationRepository.getProjectDomain(projectId);

  if (publication) {
    throw new Error("Project is already published.");
  }

  const project = await projectService.getProjectById(projectId, ownerId);
  const user = await userRepository.getUserById(ownerId);

  const { customSubdomain, subdomainType = "default" } = options;

  let hostname;
  let isCustom = false;
  let customDomain = null;

  if (subdomainType === "custom" || (customSubdomain && customSubdomain.trim())) {
    const isOwner = Boolean(user?.is_owner);
    const canCustom = Boolean(user?.is_owner || user?.can_custom_subdomain);

    if (!canCustom) {
      const err = new Error(
        "Custom subdomain privilege is restricted to authorized accounts. Please contact the Super Admin.",
      );
      err.status = 403;
      throw err;
    }

    const validation = await hostnameGenerator.validateCustomSubdomain(
      customSubdomain,
      isOwner,
    );

    if (!validation.valid) {
      const err = new Error(validation.message);
      err.status = 400;
      throw err;
    }

    hostname = validation.hostname;
    isCustom = true;
    customDomain = validation.subdomain;

    // Track active custom subdomain in subdomain_requests
    try {
      await publicationRepository.createOrUpdateSubdomainRequest(
        projectId,
        ownerId,
        validation.subdomain,
        validation.hostname,
        "approved",
        "Assigned directly with custom subdomain privilege",
      );
    } catch (reqErr) {
      console.warn("[Publication] Tracking custom subdomain request notice:", reqErr.message);
    }

    // Send email notification to Super Admin
    try {
      const notificationService = require("../services/notification.service");
      notificationService
        .notifyCustomSubdomainAssigned({
          project: project || { id: projectId, name: "Project" },
          user: {
            id: ownerId,
            username: user?.username || "developer",
            email: user?.email || "",
          },
          subdomain: validation.subdomain,
          hostname: validation.hostname,
          action: "assigned",
        })
        .catch((mailErr) => {
          console.warn("[Publication] Custom subdomain notification warning:", mailErr.message);
        });
    } catch (_) {}
  } else {
    hostname = await hostnameGenerator.generateHostname(
      project.username,
      project.name,
      {
        isOwner: Boolean(user?.is_owner),
        canCustomSubdomain: Boolean(user?.is_owner || user?.can_custom_subdomain),
      },
    );
  }

  publication = await publicationRepository.createProjectDomain(
    projectId,
    hostname,
    {
      isCustom,
      customDomain,
      isPrimary: true,
    },
  );

  const port = await getProjectListeningPort(projectId);
  const containerName = await getProjectRunningContainerName(projectId);

  publication =
    (await publicationRepository.updateProjectDomain(publication.id, {
      publication_status: "active",
      verification_status: "verified",
    })) || publication;

  // Wire reverse proxy route in Echo Router (and legacy NPM only if explicitly enabled)
  try {
    await routingService.publish({
      projectId,
      hostname: publication.hostname,
      port,
      containerName,
    });

    const cloudflareService = require("../services/cloudflare.service");
    cloudflareService.purgeHostnameCache(publication.hostname).catch(() => {});
  } catch (err) {
    console.warn(`[Publication] Routing proxy warning for ${hostname}:`, err.message);
  }

  // Zero-Config HTTPS: Provision SSL/TLS certificate automatically
  try {
    const sslService = require("../services/ssl.service");
    sslService.provisionCertificate(publication.hostname).catch((err) => {
      console.warn("[Publication] Automated SSL provisioning background warning:", err.message);
    });
  } catch (_) {}

  return publication;
};

const getPublication = async (projectId, ownerId) => {
  await projectService.verifyProjectOwnership(projectId, ownerId);

  return publicationRepository.getProjectDomain(projectId);
};

const unpublishProject = async (projectId, ownerId) => {
  await projectService.verifyProjectOwnership(projectId, ownerId);

  const publication = await publicationRepository.getProjectDomain(projectId);

  if (!publication) {
    throw new Error("Project is not published.");
  }

  // Remove reverse proxy route from Echo Router (and legacy NPM if enabled)
  try {
    await routingService.unpublish({ projectId });
  } catch (err) {
    console.warn(`[Publication] Routing unpublish warning:`, err.message);
  }

  await publicationRepository.deleteProjectDomain(projectId);

  return true;
};

const republishProject = async (projectId, ownerId = null) => {
  if (ownerId) {
    try {
      await projectService.verifyProjectOwnership(projectId, ownerId);
    } catch {}
  }

  const publication = await publicationRepository.getProjectDomain(projectId);

  if (!publication || publication.publication_status !== "active") {
    return null;
  }

  const port = await getProjectListeningPort(projectId);
  const containerName = await getProjectRunningContainerName(projectId);

  await publicationRepository.updateProjectDomain(publication.id, {
    publication_status: "active",
    verification_status: "verified",
  });

  // Refresh reverse proxy route in Echo Router (including any attached custom domains)
  try {
    await routingService.publish({
      projectId,
      hostname: publication.hostname,
      port,
      containerName,
    });

    const allDomains = await publicationRepository.listProjectDomains(projectId);
    const extraHostnames = allDomains
      .map((d) => d.hostname)
      .filter((h) => h && h !== publication.hostname);
    if (extraHostnames.length > 0) {
      const routerClient = require("../routing/router.client");
      await routerClient.invalidateCache(extraHostnames);
    }

    const cloudflareService = require("../services/cloudflare.service");
    cloudflareService
      .purgeHostnameCache([publication.hostname, ...extraHostnames])
      .catch(() => {});
  } catch (err) {
    console.warn(
      `[Publication] Routing refresh warning for ${publication.hostname}:`,
      err.message,
    );
  }

  // Zero-Config HTTPS: Provision SSL/TLS certificate automatically
  try {
    const sslService = require("../services/ssl.service");
    sslService.provisionCertificate(publication.hostname).catch((err) => {
      console.warn("[Publication] Automated SSL provisioning background warning:", err.message);
    });
  } catch (_) {}

  return publication;
};

const updateSubdomain = async (projectId, ownerId, options = {}) => {
  if (!options.bypassOwnershipCheck) {
    await projectService.verifyProjectOwnership(projectId, ownerId);
  }

  const publication = await publicationRepository.getProjectDomain(projectId);
  if (!publication) {
    const err = new Error("Project is not published. Please publish it first.");
    err.status = 404;
    throw err;
  }

  if (!ownerId && options.bypassOwnershipCheck) {
    const projRes = await pool.query(
      `SELECT owner_id FROM projects WHERE id = $1`,
      [projectId],
    );
    if (projRes.rows[0]) {
      ownerId = projRes.rows[0].owner_id;
    }
  }

  const user = await userRepository.getUserById(ownerId);
  const isOwner = Boolean(user?.is_owner);
  const canCustom = Boolean(user?.is_owner || user?.can_custom_subdomain);

  const { customSubdomain, subdomainType = "custom" } = options;

  let targetHostname;
  let isCustom = false;
  let customDomain = null;

  if (subdomainType === "custom" || (customSubdomain && customSubdomain.trim())) {
    if (!canCustom && !options.bypassApprovalCheck) {
      const err = new Error(
        "Custom subdomain privilege is restricted to authorized accounts. Please contact the Super Admin.",
      );
      err.status = 403;
      throw err;
    }

    const validation = await hostnameGenerator.validateCustomSubdomain(
      customSubdomain,
      isOwner,
      projectId,
    );

    if (!validation.valid) {
      const err = new Error(validation.message);
      err.status = 400;
      throw err;
    }

    targetHostname = validation.hostname;
    isCustom = true;
    customDomain = validation.subdomain;

    // Track updated custom subdomain in subdomain_requests
    try {
      await publicationRepository.createOrUpdateSubdomainRequest(
        projectId,
        ownerId,
        validation.subdomain,
        validation.hostname,
        "approved",
        "Updated directly with custom subdomain privilege",
      );
    } catch (reqErr) {
      console.warn("[Publication] Tracking custom subdomain update notice:", reqErr.message);
    }

    // Send email notification to Super Admin
    try {
      const notificationService = require("../services/notification.service");
      notificationService
        .notifyCustomSubdomainAssigned({
          project: { id: projectId, name: publication.project_name || "Project" },
          user: {
            id: ownerId,
            username: user?.username || "developer",
            email: user?.email || "",
          },
          subdomain: validation.subdomain,
          hostname: validation.hostname,
          action: "updated",
        })
        .catch((mailErr) => {
          console.warn("[Publication] Custom subdomain update notification warning:", mailErr.message);
        });
    } catch (_) {}
  } else {
    // Revert to standard default subdomain (username-project.devpiyush.in)
    let project;
    if (options.bypassOwnershipCheck) {
      const projRes = await pool.query(
        `SELECT p.*, u.username FROM projects p JOIN users u ON u.id = p.owner_id WHERE p.id = $1`,
        [projectId],
      );
      project = projRes.rows[0];
    } else {
      project = await projectService.getProjectById(projectId, ownerId);
    }

    if (!project) {
      const err = new Error("Project details not found.");
      err.status = 404;
      throw err;
    }

    targetHostname = await hostnameGenerator.generateHostname(
      project.username,
      project.name,
      { isOwner, canCustomSubdomain: canCustom },
    );
  }

  // If the target hostname is identical to the current hostname and custom flag matches, simply return existing
  if (targetHostname === publication.hostname && Boolean(publication.is_custom) === isCustom) {
    return publication;
  }

  const oldHostname = publication.hostname;
  const port = await getProjectListeningPort(projectId);
  const containerName = await getProjectRunningContainerName(projectId);

  // 1. Update database record in project_domains before invalidating router cache
  const updatedPublication = await publicationRepository.updateProjectDomain(
    publication.id,
    {
      hostname: targetHostname,
      is_custom: isCustom,
      custom_domain: customDomain,
      publication_status: "active",
      verification_status: "verified",
    },
  );

  // 2. Remove old route from Echo Router cache (and legacy NPM if enabled)
  try {
    await routingService.invalidateHost(oldHostname);
  } catch (err) {
    console.warn(
      `[Publication] Warning removing old proxy host ${oldHostname}:`,
      err.message,
    );
  }

  // 3. Publish new route in Echo Router (and legacy NPM if enabled)
  try {
    await routingService.publish({
      projectId,
      hostname: targetHostname,
      port,
      containerName,
    });

    const cloudflareService = require("../services/cloudflare.service");
    cloudflareService
      .purgeHostnameCache([oldHostname, targetHostname])
      .catch(() => {});
  } catch (err) {
    console.warn(
      `[Publication] Warning creating new proxy host ${targetHostname}:`,
      err.message,
    );
  }

  // 4. Provision SSL/TLS certificate for the updated hostname
  try {
    const sslService = require("../services/ssl.service");
    sslService.provisionCertificate(targetHostname).catch((err) => {
      console.warn("[Publication] Automated SSL provisioning background warning:", err.message);
    });
  } catch (_) {}

  return updatedPublication;
};

const getSubdomainRequest = async (projectId, ownerId) => {
  await projectService.verifyProjectOwnership(projectId, ownerId);
  return await publicationRepository.getSubdomainRequestByProject(projectId);
};

const requestCustomSubdomain = async (projectId, ownerId, rawSubdomain) => {
  await projectService.verifyProjectOwnership(projectId, ownerId);

  const user = await userRepository.getUserById(ownerId);
  const isOwner = Boolean(user?.is_owner);
  const canCustom = Boolean(user?.is_owner || user?.can_custom_subdomain);

  if (!canCustom) {
    const err = new Error(
      "You must have custom subdomain privilege granted by the Super Admin to request a custom subdomain.",
    );
    err.status = 403;
    throw err;
  }

  const validation = await hostnameGenerator.validateCustomSubdomain(
    rawSubdomain,
    isOwner,
    projectId,
  );

  if (!validation.valid) {
    const err = new Error(validation.message);
    err.status = 400;
    throw err;
  }

  // Privileged users have immediate approval to claim their custom subdomain
  const status = "approved";
  const reviewedBy = ownerId;
  const reviewedAt = new Date();

  const request = await publicationRepository.createOrUpdateSubdomainRequest(
    projectId,
    ownerId,
    validation.subdomain,
    validation.hostname,
    status,
    "Claimed directly with custom subdomain privilege",
  );

  // If project is already published, seamlessly update it to the claimed custom subdomain
  try {
    const pub = await publicationRepository.getProjectDomain(projectId);
    if (pub && pub.publication_status === "active") {
      await updateSubdomain(projectId, ownerId, {
        subdomainType: "custom",
        customSubdomain: validation.subdomain,
        bypassApprovalCheck: true,
      });
    }
  } catch (syncErr) {
    console.warn("[Publication] Auto-sync custom subdomain warning:", syncErr.message);
  }

  // Notify Super Admin of custom subdomain assignment
  try {
    const notificationService = require("../services/notification.service");
    let project = null;
    try {
      project = await projectService.getProjectById(projectId, ownerId);
    } catch (_) {}

    notificationService
      .notifyCustomSubdomainAssigned({
        project: project || { id: projectId, name: "Project" },
        user: {
          id: ownerId,
          username: user?.username || "developer",
          email: user?.email || "developer@domain",
        },
        subdomain: validation.subdomain,
        hostname: validation.hostname,
        action: "assigned",
      })
      .catch((mailErr) => {
        console.warn("[Publication] Custom subdomain notification warning:", mailErr.message);
      });
  } catch (notifErr) {
    console.warn("[Publication] Failed to queue subdomain notification:", notifErr.message);
  }

  return request;
};

const cancelSubdomainRequest = async (projectId, ownerId) => {
  await projectService.verifyProjectOwnership(projectId, ownerId);
  await publicationRepository.deleteSubdomainRequestByProject(projectId);
  return { success: true, message: "Subdomain request cancelled." };
};

module.exports = {
  checkCustomSubdomainAvailability,
  publishProject,
  getPublication,
  unpublishProject,
  republishProject,
  updateSubdomain,
  getSubdomainRequest,
  requestCustomSubdomain,
  cancelSubdomainRequest,
};
