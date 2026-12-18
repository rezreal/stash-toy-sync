// Bundles src/index.tsx into plugin/toysync.js. React comes from
// window.PluginApi at runtime and is never bundled. The Shockspot's 3D view
// (three.js) is a bundle of its own, plugin/vendor/shockspot3d.js, loaded
// only when its preview is opened.
import * as esbuild from "esbuild";

const options = {
  entryPoints: ["src/index.tsx"],
  outfile: "plugin/toysync.js",
  bundle: true,
  format: "iife",
  target: "es2020",
  jsxFactory: "React.createElement",
  jsxFragment: "React.Fragment",
  inject: ["src/ui/react-shim.ts"],
  legalComments: "none",
  logLevel: "info",
};

const view3d = {
  entryPoints: ["src/shockspot/view3d/entry.ts"],
  outfile: "plugin/vendor/shockspot3d.js",
  bundle: true,
  format: "iife",
  target: "es2020",
  minify: true,
  legalComments: "none",
  banner: { js: "/* Toy Sync: the Shockspot 3D view, with three.js (MIT, see three.LICENSE) */" },
  logLevel: "info",
};

if (process.argv.includes("--watch")) {
  for (const o of [options, view3d]) await (await esbuild.context(o)).watch();
} else {
  await Promise.all([esbuild.build(options), esbuild.build(view3d)]);
}
