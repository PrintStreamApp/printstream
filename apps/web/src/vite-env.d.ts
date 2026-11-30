/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

interface ImportMetaEnv {
	readonly VITE_API_BASE_URL?: string
}

interface ImportMeta {
	readonly env: ImportMetaEnv
}

/** A few entries of a wording catalog, picked at build time (`apps/web/catalogSubset.ts`). */
declare module 'catalog-subset:*' {
	const entries: Readonly<Record<string, string>>
	export default entries
}
