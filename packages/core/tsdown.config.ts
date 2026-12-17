import { defineConfig, type UserConfig } from "tsdown"
import { strictAnnotations } from "../../tooling/gates/src/strict-annotations.ts"

// ADR-0002: ESM-only, .d.ts via isolatedDeclarations (oxc transformer, no TS compiler API).
const config: UserConfig = defineConfig({
  entry: ["src/index.ts", "src/async.ts", "src/gen.ts", "src/wire.ts"],
  format: "esm",
  platform: "neutral",
  target: "es2024",
  dts: true,
  fixedExtension: false,
  clean: true,
  treeshake: true,
  // A pure annotation Rolldown cannot use fails the build instead of warning.
  plugins: [strictAnnotations]
})

export default config
