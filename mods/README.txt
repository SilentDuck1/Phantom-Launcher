Phantom client jars, one folder per Minecraft version:
  mods/1.21.11/phantom-client-0.1.0.jar
  mods/1.21.1/phantom-client-0.1.0.jar

Build them from the Phantom client projects (gradlew build, then build\libs) and copy them
here. The installer bundles them, and the launcher copies the right one into each setup's
mods folder when you press Play.
