const fs = require("fs/promises");
const path = require("path");
const docker = require("../docker/docker.client");
const storage = require("../config/storage");
const { addServerLog } = require("../services/serverLog.service");

const KEEP_IMAGES_PER_PROJECT =
  Math.max(1, Number(process.env.DOCKER_KEEP_IMAGES_PER_PROJECT) || 2);
const BUILD_CACHE_MAX_AGE = process.env.DOCKER_BUILD_CACHE_MAX_AGE || "24h";
const TEMP_FILE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Safely prunes old tagged EchoServer deployment images (`echoserver-<id>:<ver>`)
 * while preserving images attached to any existing container and the newest N
 * images per project for rollbacks.
 */
async function pruneOldProjectImages() {
  let deletedCount = 0;
  let reclaimedBytes = 0;

  try {
    const [images, containers] = await Promise.all([
      docker.listImages({ all: false }),
      docker.listContainers({ all: true }),
    ]);

    const inUseImageIds = new Set(containers.map((c) => c.ImageID).filter(Boolean));
    const byProject = new Map();

    for (const img of images || []) {
      const tags = Array.isArray(img.RepoTags) ? img.RepoTags : [];
      const projectTags = tags.filter((t) =>
        /^(echoserver|echohub|echo-project)-[^:]+:.+/.test(t),
      );
      if (projectTags.length === 0) continue;

      const projectKey = projectTags[0].split(":")[0];
      if (!byProject.has(projectKey)) byProject.set(projectKey, []);
      byProject.get(projectKey).push({
        id: img.Id,
        tags: projectTags,
        created: Number(img.Created || 0),
        size: Math.max(0, Number(img.Size || 0) - Number(img.SharedSize || 0)),
      });
    }

    for (const list of byProject.values()) {
      list.sort((a, b) => b.created - a.created);
      const candidates = list.slice(KEEP_IMAGES_PER_PROJECT);

      for (const candidate of candidates) {
        if (inUseImageIds.has(candidate.id)) continue;

        try {
          await docker.getImage(candidate.id).remove({ force: false });
          deletedCount += 1;
          reclaimedBytes += candidate.size;
        } catch (err) {
          if (err?.statusCode !== 409 && err?.statusCode !== 404) {
            console.warn(
              `[DockerPrune] Could not remove old project image ${candidate.tags[0]}:`,
              err.message,
            );
          }
        }
      }
    }
  } catch (err) {
    console.warn("[DockerPrune] Old project image prune warning:", err.message);
  }

  return { deletedCount, reclaimedBytes };
}

/**
 * Removes stale temporary files older than 24 hours under storage.temp.
 */
async function pruneStaleTempFiles() {
  let reclaimedBytes = 0;
  if (!storage.temp) return reclaimedBytes;

  try {
    const entries = await fs.readdir(storage.temp, { withFileTypes: true });
    const cutoff = Date.now() - TEMP_FILE_MAX_AGE_MS;

    for (const entry of entries) {
      const targetPath = path.join(storage.temp, entry.name);
      try {
        const stat = await fs.stat(targetPath);
        if (stat.mtimeMs < cutoff) {
          reclaimedBytes += stat.isDirectory() ? 0 : stat.size;
          await fs.rm(targetPath, { recursive: true, force: true });
        }
      } catch {}
    }
  } catch {}

  return reclaimedBytes;
}

/**
 * Runs garbage collection across Docker layers, old deployment images,
 * build cache, stopped containers, and expired temp artifacts.
 */
const runDockerPruneJob = async () => {
  try {
    let imagesDeleted = 0;
    let spaceReclaimedBytes = 0;
    let containersDeleted = 0;

    // 1. Prune stopped containers
    try {
      const containerRes = await docker.pruneContainers();
      containersDeleted = containerRes?.ContainersDeleted?.length || 0;
      spaceReclaimedBytes += Number(containerRes?.SpaceReclaimed || 0);
    } catch (err) {
      console.warn("[DockerPrune] Container prune warning:", err.message);
    }

    // 2. Prune old unused project deployment images (keep latest N per project)
    const oldProjRes = await pruneOldProjectImages();
    imagesDeleted += oldProjRes.deletedCount;
    spaceReclaimedBytes += oldProjRes.reclaimedBytes;

    // 3. Prune dangling images (<none> intermediate layers from builds)
    try {
      const imageRes = await docker.pruneImages({
        filters: { dangling: { true: true } },
      });
      imagesDeleted += imageRes?.ImagesDeleted?.length || 0;
      spaceReclaimedBytes += Number(imageRes?.SpaceReclaimed || 0);
    } catch (err) {
      console.warn("[DockerPrune] Image prune warning:", err.message);
    }

    // 4. Prune unused BuildKit / builder cache older than BUILD_CACHE_MAX_AGE
    try {
      if (typeof docker.pruneBuilder === "function") {
        let buildRes;
        try {
          buildRes = await docker.pruneBuilder({
            all: true,
            filters: { "unused-for": [BUILD_CACHE_MAX_AGE] },
          });
        } catch {
          buildRes = await docker.pruneBuilder();
        }
        spaceReclaimedBytes += Number(buildRes?.SpaceReclaimed || 0);
      }
    } catch (err) {
      console.warn("[DockerPrune] Builder prune warning:", err.message);
    }

    // 5. Clean expired temp artifacts
    spaceReclaimedBytes += await pruneStaleTempFiles();

    const reclaimedMB = (spaceReclaimedBytes / (1024 * 1024)).toFixed(1);
    const summary = `Docker garbage collection completed: ${imagesDeleted} unused/dangling images, ${containersDeleted} stopped containers pruned (${reclaimedMB} MB reclaimed).`;

    addServerLog({
      level: "info",
      source: "docker",
      message: summary,
      details: {
        imagesDeleted,
        containersDeleted,
        spaceReclaimedBytes,
      },
    });

    console.log(`[DockerPrune] ${summary}`);

    return {
      success: true,
      imagesDeleted,
      containersDeleted,
      spaceReclaimedBytes,
      reclaimedMB: Number(reclaimedMB),
      message: summary,
    };
  } catch (err) {
    const errorMsg = `Docker prune failed: ${err.message}`;
    addServerLog({
      level: "warn",
      source: "docker",
      message: errorMsg,
    });
    console.warn(`[DockerPrune] ${errorMsg}`);
    return {
      success: false,
      message: errorMsg,
    };
  }
};

module.exports = {
  runDockerPruneJob,
  pruneOldProjectImages,
};
