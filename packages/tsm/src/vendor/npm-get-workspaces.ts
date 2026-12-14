// Vendored from npm/cli, lib/utils/get-workspaces.js, as published in npm@12.2.3.
// Copyright (c) npm, Inc. and Contributors. Licensed under the Artistic License 2.0.
// The logic is unchanged; only the module syntax and types differ.
// Drop this file once npm exports get-workspaces.
import { relative, resolve } from "node:path";
import mapWorkspaces from "@npmcli/map-workspaces";
import pkgJson from "@npmcli/package-json";
import { minimatch } from "minimatch";

const globify = (pattern: string): string => pattern.split("\\").join("/");

export type GetWorkspacesOptions = {
  readonly path: string;
  readonly includeWorkspaceRoot: boolean;
  readonly relativeFrom: string;
};

export const getWorkspaces = async (
  filters: readonly string[],
  { path, includeWorkspaceRoot, relativeFrom }: GetWorkspacesOptions,
): Promise<Map<string, string>> => {
  const { content: pkg } = await pkgJson.normalize(path);
  const workspaces = await mapWorkspaces({ cwd: path, pkg });
  let res = new Map<string, string>();
  if (includeWorkspaceRoot) {
    res.set(pkg.name, path);
  }

  if (filters.length === 0) {
    res = new Map([...res, ...workspaces]);
  }

  for (const filterArg of filters) {
    for (const [workspaceName, workspacePath] of workspaces.entries()) {
      let relativePath = relative(relativeFrom, workspacePath);
      if (filterArg.startsWith("./")) {
        relativePath = `./${relativePath}`;
      }
      const relativeFilter = relative(path, filterArg);
      if (
        filterArg === workspaceName ||
        resolve(relativeFrom, filterArg) === workspacePath ||
        minimatch(relativePath, `${globify(relativeFilter)}/*`) ||
        minimatch(relativePath, `${globify(filterArg)}/*`)
      ) {
        res.set(workspaceName, workspacePath);
      }
    }
  }

  if (res.size === 0) {
    const detail =
      filters.length > 0 ? `:\n ${filters.reduce((acc, filterArg) => `${acc} --workspace=${filterArg}`, "")}` : "!";
    throw new Error(`No workspaces found${detail}`);
  }

  return res;
};
