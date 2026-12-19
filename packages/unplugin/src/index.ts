import type { CspPluginOptions } from '@csp-plugins/shared/types';

import createEsbuild from './esbuild.ts';
import createRollup from './rollup.ts';
import createVite from './vite.ts';
import createWebpack from './webpack.ts';

// Keep the aggregate entry usable with just one peer installed. The dedicated
// subpaths additionally expose the full host-specific hook declarations.
type Factory<T> = (options?: CspPluginOptions) => T;
export const vite: Factory<{ name: string }> = createVite;
export const rollup: Factory<{ name: string }> = createRollup;
export const esbuild: Factory<{ name: string; setup(build: never): void }> = createEsbuild;
export const webpack: Factory<{ apply(compiler: never): void }> = createWebpack;
export { default as nuxt } from './nuxt.ts';
export { DevServerIntegration } from './dev-server-integration.ts';
export { CommonAssetTracker } from '@csp-plugins/shared/asset-tracker';
export { ManifestWriter } from '@csp-plugins/shared/manifest-writer';
export { PostBuildDetector } from '@csp-plugins/shared/post-build-detector';

export type {
	AssetManifest,
	AssetTracker,
	CspPluginOptions,
	TrackedAsset,
} from '@csp-plugins/shared/types';
