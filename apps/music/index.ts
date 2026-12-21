// The entry: the theme first (it sets ui-core's colours before any style is made, src/theme.ts), a directly opened
// tab's Home entry (web), then the router.
import "./src/theme-boot.ts";
import "./src/home-boot.ts";
import "expo-router/entry";
