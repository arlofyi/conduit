// Metro asset modules that are not images (see metro.config.js): `require` yields an asset id.
declare module "*.txt" {
  const asset: number;
  export default asset;
}
