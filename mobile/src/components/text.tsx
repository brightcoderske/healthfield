import { StyleSheet, Text as NativeText, TextInput as NativeTextInput, type TextProps, type TextStyle } from "react-native";
import type { ComponentProps } from "react";

/** The website's typeface. Each weight is its own file, so a weight has to be asked for by name. */
export function face(weight: TextStyle["fontWeight"]) {
  const heavy = Number(weight === "bold" ? 700 : weight) || 400;
  return heavy >= 800 ? "Geist_800ExtraBold" : heavy >= 700 ? "Geist_700Bold" : heavy >= 600 ? "Geist_600SemiBold" : "Geist_400Regular";
}
export function Text({ style, ...props }: TextProps) {
  return <NativeText {...props} style={[style, { fontFamily: face(StyleSheet.flatten(style)?.fontWeight), fontWeight: undefined }]} />;
}
export function TextInput({ style, ...props }: ComponentProps<typeof NativeTextInput>) {
  return <NativeTextInput {...props} style={[style, { fontFamily: "Geist_400Regular" }]} />;
}
