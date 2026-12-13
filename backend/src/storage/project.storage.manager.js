const path = require("path");
const fs = require("fs/promises");

const STORAGE_ROOT =
  process.env.STORAGE_ROOT || path.join(process.cwd(), "storage");

const PROJECT_ROOT = path.join(STORAGE_ROOT, "projects");

const getProjectRoot = (projectId) => {
  return path.join(PROJECT_ROOT, projectId.toString());
};

const getProjectFilesRoot = (projectId) => {
  return path.join(getProjectRoot(projectId), "files");
};

const getProjectTrashRoot = (projectId) => {
  return path.join(getProjectRoot(projectId), "trash");
};

const getProjectBuildRoot = (projectId) => {
  return path.join(getProjectRoot(projectId), "build");
};

const getProjectRuntimeRoot = (projectId) => {
  return path.join(getProjectRoot(projectId), "runtime");
};

const getProjectLogsRoot = (projectId) => {
  return path.join(getProjectRoot(projectId), "logs");
};

const resolveProjectStoragePath = (projectId, relativePath) => {
  const root = path.resolve(getProjectFilesRoot(projectId));
  const cleanRelative = (relativePath || "").replace(/\\/g, "/");
  const resolved = path.resolve(root, cleanRelative);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    const error = new Error("Path traversal detected");
    error.status = 400;
    throw error;
  }
  return resolved;
};

const resolveProjectTrashPath = (projectId, fileId) => {
  const root = path.resolve(getProjectTrashRoot(projectId));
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

const ensureProjectWorkspace = async (projectId) => {
  const projectRoot = getProjectRoot(projectId);
  const filesRoot = getProjectFilesRoot(projectId);
  const trashRoot = getProjectTrashRoot(projectId);
  const buildRoot = getProjectBuildRoot(projectId);
  const runtimeRoot = getProjectRuntimeRoot(projectId);
  const logsRoot = getProjectLogsRoot(projectId);

  const directories = [
    projectRoot,
    filesRoot,
    trashRoot,
    buildRoot,
    runtimeRoot,
    logsRoot,
  ];

  for (const directory of directories) {
    await fs.mkdir(directory, {
      recursive: true,
    });
  }

  return {
    projectRoot,
    filesRoot,
    buildRoot,
    runtimeRoot,
    logsRoot,
  };
};

module.exports = {
  STORAGE_ROOT,
  PROJECT_ROOT,

  getProjectRoot,
  getProjectFilesRoot,
  getProjectTrashRoot,
  getProjectBuildRoot,
  getProjectRuntimeRoot,
  getProjectLogsRoot,

  resolveProjectStoragePath,
  resolveProjectTrashPath,
  ensureProjectWorkspace,
};
