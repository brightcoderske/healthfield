// Optional parts of expo-router (for a side menu) that this app never uses. npm installs them
// anyway; leaving them out keeps the app smaller and avoids a Windows path-length build error.
// Remove a line here before using that library.
const leaveOut = { platforms: { android: null, ios: null } };

module.exports = {
  dependencies: {
    "react-native-gesture-handler": leaveOut,
    "react-native-reanimated": leaveOut,
    "react-native-worklets": leaveOut,
  },
};
