import { bindings, defineConfig, exports } from "cf/config";

/**
 * Secret-like files were detected but not read or migrated: .env.example. Only `secrets.required` entries are migrated.
 * @see https://developers.cloudflare.com/workers/configuration/secrets/
 */

export default defineConfig({
	worker: {
		name: "lendloop",
		compatibilityDate: "2025-12-01",
		compatibilityFlags: [
			"nodejs_compat",
		],
		entrypoint: "cloudflare/worker.js",
		assets: {
			notFoundHandling: "single-page-application",
			runWorkerFirst: [
				"/api/*",
			],
		},
		env: {
			REQUIRE_PHOTOS: bindings.text("true"),
			DESK_ROOM: bindings.durableObject({
				/**
				 * cf migrate: `DESK_ROOM` binds to `DeskRoom`, which this Worker exports. Use `exports.DeskRoom` from `cloudflare:workers` (or `ctx.exports.DeskRoom`) instead: it's typed, and in a Preview it stays inside the Preview. Then remove `DESK_ROOM` from `worker.env`.
				 * @see https://developers.cloudflare.com/workers/runtime-apis/context/#exports
				 */
				worker: "lendloop",
				exportName: "DeskRoom",
			}),
			AI: bindings.ai({}),
			ASSETS: bindings.assets(),
		},
		exports: {
			DeskRoom: exports.durableObject({
				storage: "sqlite",
			}),
		},
	},
});
