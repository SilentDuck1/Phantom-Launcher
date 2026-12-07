Phantom client jars, one folder per Minecraft version, for example:
  mods/26.2/phantom-client-<version>.jar
  mods/1.21.11/phantom-client-<version>.jar

Build them from the Phantom mod project with "gradlew copyToLauncher", which builds every
version and puts each jar here (removing the old one). The installer bundles them, and the
launcher copies the right one into each setup's mods folder when you press Play.
