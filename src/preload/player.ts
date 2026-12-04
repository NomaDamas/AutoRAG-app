import { contextBridge, ipcRenderer, webUtils } from "electron";
import { installAppearancePreload } from "./appearance";
import { createPlayerWindowBridge } from "../player/node/bridge";
import { languageFromArgv } from "../shared/language-contract";

installAppearancePreload(ipcRenderer);
contextBridge.exposeInMainWorld("player", createPlayerWindowBridge(ipcRenderer, webUtils, process.platform, languageFromArgv(process.argv)));
