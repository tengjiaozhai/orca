"""Apply validation-only IO gate to a disposable mobile checkout. Never commit these changes."""
import pathlib
import shutil
import sys
root = pathlib.Path(sys.argv[1]).resolve()
fixture = pathlib.Path(__file__).with_name('native-fixture-entry.js')
host_store = root / 'mobile/src/host-catalog/host-store.ts'
original = host_store.read_text()
needle = """export const loadHostCatalog = async (): Promise<HostCatalogEntry[]> =>
  (await loadHostListSnapshot()).catalog"""
replacement = """export const loadHostCatalog = async (): Promise<HostCatalogEntry[]> => {
  await (globalThis as typeof globalThis & { __orcaFixtureCatalogGate?: Promise<void> })
    .__orcaFixtureCatalogGate
  return (await loadHostListSnapshot()).catalog
}"""
if original.count(needle) != 1:
    raise RuntimeError("Catalog source has changed; do not silently modify")
host_store.write_text(original.replace(needle, replacement))
shutil.copyfile(fixture, root / 'mobile/index.js')
