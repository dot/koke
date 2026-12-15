import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "koke-google-signin-spike",
		compatibilityDate: "2026-11-01",
		entrypoint: "src/index.js",
		// Served from a hostname attached outside this file, like koke itself (ADR 1).
		workersDev: false,
		previewUrls: false,
		observability: { enabled: false },
		env: {
			GOOGLE_CLIENT_ID: bindings.secret(),
			GOOGLE_CLIENT_SECRET: bindings.secret(),
		},
	},
});
