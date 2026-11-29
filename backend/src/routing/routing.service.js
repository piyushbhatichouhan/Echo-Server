const repository = require("./npm.repository");
const health = require("./health.service");
const routerClient = require("./router.client");
const publicationRepository = require("../publication/publication.repository");

const isLegacyNpmEnabled = () => process.env.ENABLE_NPM_ROUTING === "true";

const publish = async ({
  projectId,
  hostname,
  port,
  containerName = null,
}) => {
  console.log(`[Routing] Publishing ${hostname} via Echo Router`);

  await routerClient.invalidateCache(hostname);

  if (isLegacyNpmEnabled()) {
    await repository.publishHost({
      projectId,
      hostname,
      port,
      containerName,
    });
    const healthy = await health.checkPublication(hostname);

    if (!healthy) {
      throw new Error("Publication health check failed.");
    }
  }

  return true;
};

const invalidateHost = async (hostname) => {
  if (!hostname) return;

  await routerClient.invalidateCache(hostname);

  if (isLegacyNpmEnabled()) {
    await repository.removeHost({ hostname });
  }
};

const unpublish = async ({ projectId }) => {
  const domains = await publicationRepository.listProjectDomains(projectId);

  if (domains && domains.length > 0) {
    await routerClient.invalidateCache(domains.map((d) => d.hostname));

    if (isLegacyNpmEnabled()) {
      for (const domain of domains) {
        console.log(`[Routing] Removing proxy host ${domain.hostname}`);
        try {
          await repository.removeHost({
            hostname: domain.hostname,
          });
        } catch (err) {
          console.warn(
            `[Routing] Failed to remove proxy host ${domain.hostname} from NPM:`,
            err.message,
          );
        }
      }
    }
  }

  // Remove publication from database
  await publicationRepository.deleteProjectDomain(projectId);

  return true;
};

module.exports = {
  publish,
  invalidateHost,
  unpublish,
};
