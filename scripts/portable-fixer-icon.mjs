// Build-time only. Rebrand a COPY of the Electron executable, preserving its machine type.
// resedit is supplied by the lock-resolved Electron packaging toolchain.
import { Data, NtExecutable, NtExecutableResource, Resource } from "resedit";

export function portableExecutableIcon(bytes, ico) {
  const executable = NtExecutable.from(bytes); // Reject signed inputs; never silently invalidate a signature.
  const machine = executable.newHeader.fileHeader.machine;
  const resources = NtExecutableResource.from(executable);
  const icon = Data.IconFile.from(ico);
  if (!icon.icons.length) throw new Error("The portable Fixer icon has no images.");
  const groups = Resource.IconGroupEntry.fromEntries(resources.entries);
  const targets = groups.length ? groups.map(group => ({ id: group.id, lang: group.lang })) : [{ id: 1, lang: 1033 }];
  for (const group of targets) Resource.IconGroupEntry.replaceIconsForResource(resources.entries, group.id, group.lang, icon.icons.map(item => item.data));
  // Windows Explorer and Task Manager use VERSIONINFO, independently of the file name.
  // Keep all version numbers, translations and other publisher metadata unchanged.
  let versionEntries = resources.entries.filter(entry => entry.type === 16);
  if (!versionEntries.length) {
    const entry = Resource.VersionInfo.create(1033, {}, []).generateResource();
    resources.entries.push(entry);
    versionEntries = [entry];
  }
  for (const entry of versionEntries) {
    const version = Resource.VersionInfo.fromEntries([entry])[0];
    const languages = version.getAllLanguagesForStringValues();
    const needsLanguage = languages.length === 0;
    if (!languages.length) languages.push({ lang: typeof entry.lang === "number" ? entry.lang : 1033, codepage: 1200 });
    for (const language of languages) version.setStringValues(language, {
      ProductName: "Fixer", FileDescription: "Fixer", InternalName: "Fixer", OriginalFilename: "Fixer.exe",
    }, needsLanguage);
    entry.bin = version.generateResource().bin;
  }
  resources.outputResource(executable);
  const result = Buffer.from(executable.generate());
  const reparsed = NtExecutable.from(result);
  if (reparsed.newHeader.fileHeader.machine !== machine) throw new Error("Icon replacement changed the executable architecture.");
  return result;
}
