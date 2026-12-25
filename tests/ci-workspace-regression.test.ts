import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));

describe("reproducible workspace installs", () => {
  const root = json("package.json");
  const amplify = json("amplify/package.json");
  const { packages } = json("package-lock.json");

  it("locks the manifest of every declared workspace and its linked package", () => {
    expect(root.workspaces).toContain("amplify");
    expect(packages[""].workspaces).toEqual(root.workspaces);
    for (const workspace of root.workspaces) {
      const manifest = json(`${workspace}/package.json`);
      expect(packages[workspace]).toBeDefined();
      expect(packages[workspace].dependencies ?? {}).toEqual(manifest.dependencies ?? {});
      expect(packages[workspace].devDependencies ?? {}).toEqual(manifest.devDependencies ?? {});
      expect(packages[`node_modules/${manifest.name}`]).toMatchObject({
        resolved: workspace,
        link: true,
      });
    }
  });

  it("retains infrastructure build tools and the application runtime dependency", () => {
    for (const name of ["@aws-amplify/backend", "@aws-amplify/backend-cli"]) {
      expect(amplify.devDependencies[name]).toBeDefined();
      expect(packages[`node_modules/${name}`]).toMatchObject({ dev: true });
    }
    expect(root.dependencies["aws-amplify"]).toBeDefined();
    expect(packages["node_modules/aws-amplify"].dev).not.toBe(true);
  });

  it("keeps the pinned Node/npm versions and lockfile metadata aligned", () => {
    const node = readFileSync(".nvmrc", "utf8").trim();
    expect(node).toMatch(/^24\./);
    expect(packages[""].engines).toEqual(root.engines);
    const npm = root.packageManager.replace(/^npm@/, "");
    expect(readFileSync(".github/workflows/ci.yml", "utf8")).toContain(`npm@${npm}`);
    expect(readFileSync("amplify.yml", "utf8")).toContain(`npm@${npm}`);
  });
});
