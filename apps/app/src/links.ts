// The links Catodi hands out (auth spec §§8-11) and a typed server address are read by packages/account (the same
// in both apps).
export { fragment, type Link, parseLink, showCode, tvCode } from "@catodi/account";
