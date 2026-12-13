const path = require("path");
const fs = require("fs/promises");

const CLOUD_ROOT =
  process.env.CLOUD_PATH ||
  path.join(
    process.env.STORAGE_ROOT || path.join(process.cwd(), "storage"),
    "cloud",
  );

const getCloudRoot = (userId) => {
  return path.join(CLOUD_ROOT, userId.toString());
};

const getCloudFilesRoot = (userId) => {
  return path.join(getCloudRoot(userId), "files");
};

const getCloudTrashRoot = (userId) => {
  return path.join(getCloudRoot(userId), "trash");
};

const resolveCloudTrashPath = (userId, fileId) => {
  const root = path.resolve(getCloudTrashRoot(userId));
  const cleanId = String(fileId || "").replace(/[\\/]/g, "");
  if (!cleanId) {
    const error = new Error("Invalid trash file identifier");
    error.status = 400;
    throw error;
  }
  const resolved = path.resolve(root, cleanId);
  if (!resolved.startsWith(root + path.sep)) {
    const error = new Error("Path traversal detected");
    error.status = 400;
    throw error;
  }
  return resolved;
};

const ensureCloudRoot = async (userId) => {
  const root = getCloudRoot(userId);

  await fs.mkdir(root, {
    recursive: true,
  });

  return root;
};

module.exports = {
  CLOUD_ROOT,
  getCloudRoot,
  getCloudFilesRoot,
  getCloudTrashRoot,
  resolveCloudTrashPath,
  ensureCloudRoot,
};
