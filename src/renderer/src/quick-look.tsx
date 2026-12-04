import { mountQuickLookWindow } from "../../preview/ui/QuickLookWindow";
import "../styles/quick-look.css";
import { guardKeyViewLoop } from "./lib/key-view-loop-guard";

// ⌃⇥ must never leave the page: unanswered, macOS moves focus out of the preview.
guardKeyViewLoop();
mountQuickLookWindow();
