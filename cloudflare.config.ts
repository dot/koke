import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
	worker: {
		name: "koke",
		compatibilityDate: "2026-11-01",
		entrypoint: "src/worker/index.ts",
		// Request logs would record invitation codes from /invite/<code> URLs (ADR 2: codes never reach logs).
		observability: {
			enabled: false,
		},
		assets: {
			notFoundHandling: "single-page-application",
			// Everything else is the PWA's static files; these paths need the Worker.
			runWorkerFirst: [
				"/api/*",
				"/invite/*",
				"/manifest/*",
			],
		},
		// L6: the "still studying?" job (docs/api.md).
		triggers: [triggers.scheduled({ schedule: "* * * * *" })],
		env: {
			DB: bindings.d1({
				name: "koke",
				id: "6e83e00e-0457-4fea-83d7-fb780ba304fe",
			}),
			ASSETS: bindings.assets(),
			// The VAPID private key as a JWK, and the contact URL push services may use (RFC 8292).
			VAPID_PRIVATE_JWK: bindings.secret(),
			VAPID_SUBJECT: bindings.secret(),
		},
	},
});
