import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const manifestPath = resolve('android/app/src/main/AndroidManifest.xml');
const mainActivityPath = resolve('android/app/src/main/java/io/lob/share/MainActivity.java');

if (!existsSync(manifestPath) || !existsSync(mainActivityPath)) {
  console.error('Android project not found. Run `npm run android:setup` first.');
  process.exit(1);
}

let xml = readFileSync(manifestPath, 'utf8');
const internetPermission = '<uses-permission android:name="android.permission.INTERNET" />';
if (!xml.includes('android.permission.INTERNET')) {
  xml = xml.replace('<application', `  ${internetPermission}\n  <application`);
}
const multicastPermission = '<uses-permission android:name="android.permission.CHANGE_WIFI_MULTICAST_STATE" />';
if (!xml.includes('android.permission.CHANGE_WIFI_MULTICAST_STATE')) {
  xml = xml.replace('<application', `  ${multicastPermission}\n  <application`);
}
const localNetworkPermission = '<uses-permission android:name="android.permission.ACCESS_LOCAL_NETWORK" />';
if (!xml.includes('android.permission.ACCESS_LOCAL_NETWORK')) {
  xml = xml.replace('<application', `  ${localNetworkPermission}\n  <application`);
}
xml = xml.replace(/android:label="[^"]*"/, 'android:label="Lob"');
if (!xml.includes('android:icon=')) xml = xml.replace('<application', '<application android:icon="@mipmap/ic_launcher"');
else xml = xml.replace(/android:icon="[^"]*"/, 'android:icon="@mipmap/ic_launcher"');
if (!xml.includes('android:roundIcon=')) xml = xml.replace('<application', '<application android:roundIcon="@mipmap/ic_launcher_round"');
else xml = xml.replace(/android:roundIcon="[^"]*"/, 'android:roundIcon="@mipmap/ic_launcher_round"');
writeFileSync(manifestPath, xml);

// Replace Capacitor's starter launcher artwork with the Lob mark bundled here.
const iconRoot = resolve('android-icons');
const nativeRes = resolve('android/app/src/main/res');
for (const density of ['mipmap-mdpi', 'mipmap-hdpi', 'mipmap-xhdpi', 'mipmap-xxhdpi', 'mipmap-xxxhdpi']) {
  const sourceDir = resolve(iconRoot, density);
  if (!existsSync(sourceDir)) continue;
  const targetDir = resolve(nativeRes, density);
  mkdirSync(targetDir, { recursive: true });
  for (const filename of ['ic_launcher.png', 'ic_launcher_round.png']) {
    const source = resolve(sourceDir, filename);
    if (existsSync(source)) {
      copyFileSync(source, resolve(targetDir, filename));
    }
  }
}

let activity = readFileSync(mainActivityPath, 'utf8');
const packageName = activity.match(/^package\s+([\w.]+);/m)?.[1];
if (!packageName) {
  console.error('Could not determine the Android application package from MainActivity.java.');
  process.exit(1);
}

const pluginDir = resolve('android/app/src/main/java', ...packageName.split('.'));
mkdirSync(pluginDir, { recursive: true });
const pluginPath = resolve(pluginDir, 'LobStoragePlugin.java');
const pluginSource = `package ${packageName};

import android.content.ContentValues;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

@CapacitorPlugin(name = "LobStorage")
public class LobStoragePlugin extends Plugin {
    private static final class PendingFile {
        final Uri uri;
        final File file;
        final OutputStream stream;
        final String location;

        PendingFile(Uri uri, File file, OutputStream stream, String location) {
            this.uri = uri;
            this.file = file;
            this.stream = stream;
            this.location = location;
        }
    }

    private final ConcurrentHashMap<String, PendingFile> pendingFiles = new ConcurrentHashMap<>();

    private String cleanName(String value) {
        String original = value == null ? "download" : value;
        StringBuilder cleaned = new StringBuilder();
        for (int index = 0; index < original.length(); index++) {
            char character = original.charAt(index);
            int code = (int) character;
            boolean unsafe = code < 32 || code == 127 || code == 34 || code == 42 || code == 47 || code == 58 || code == 60 || code == 62 || code == 63 || code == 92 || code == 124;
            cleaned.append(unsafe ? '_' : character);
        }
        String name = cleaned.toString().trim();
        if (name.isEmpty()) name = "download";
        return name.length() > 180 ? name.substring(0, 180) : name;
    }

    @PluginMethod
    public void begin(PluginCall call) {
        String name = cleanName(call.getString("name"));
        String mime = call.getString("mimeType");
        if (mime == null || mime.trim().isEmpty()) mime = "application/octet-stream";
        String id = UUID.randomUUID().toString();

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentValues values = new ContentValues();
                values.put(MediaStore.Downloads.DISPLAY_NAME, name);
                values.put(MediaStore.Downloads.MIME_TYPE, mime);
                values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Lob");
                values.put(MediaStore.Downloads.IS_PENDING, 1);
                Uri uri = getContext().getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri == null) throw new IllegalStateException("Android could not create the download file.");
                OutputStream stream = getContext().getContentResolver().openOutputStream(uri, "w");
                if (stream == null) throw new IllegalStateException("Android could not open the download file.");
                pendingFiles.put(id, new PendingFile(uri, null, stream, "Downloads/Lob/" + name));
            } else {
                File base = getContext().getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                if (base == null) throw new IllegalStateException("Android storage is unavailable.");
                File folder = new File(base, "Lob");
                if (!folder.exists() && !folder.mkdirs()) throw new IllegalStateException("Could not create the Lob downloads folder.");
                File file = new File(folder, name);
                OutputStream stream = new FileOutputStream(file, false);
                pendingFiles.put(id, new PendingFile(null, file, stream, file.getAbsolutePath()));
            }
            JSObject result = new JSObject();
            result.put("id", id);
            call.resolve(result);
        } catch (Exception error) {
            call.reject(error.getMessage() == null ? "Could not prepare the download." : error.getMessage());
        }
    }

    @PluginMethod
    public void append(PluginCall call) {
        String id = call.getString("id");
        String base64 = call.getString("base64");
        PendingFile file = pendingFiles.get(id);
        if (file == null || base64 == null) {
            call.reject("The download session is not available.");
            return;
        }
        try {
            byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
            file.stream.write(bytes);
            call.resolve();
        } catch (Exception error) {
            call.reject(error.getMessage() == null ? "Could not write a download part." : error.getMessage());
        }
    }

    @PluginMethod
    public void finish(PluginCall call) {
        String id = call.getString("id");
        PendingFile file = pendingFiles.remove(id);
        if (file == null) {
            call.reject("The download session is not available.");
            return;
        }
        try {
            file.stream.flush();
            file.stream.close();
            if (file.uri != null) {
                ContentValues values = new ContentValues();
                values.put(MediaStore.Downloads.IS_PENDING, 0);
                getContext().getContentResolver().update(file.uri, values, null, null);
            }
            JSObject result = new JSObject();
            result.put("location", file.location);
            call.resolve(result);
        } catch (Exception error) {
            call.reject(error.getMessage() == null ? "Could not finish saving the file." : error.getMessage());
        }
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        String id = call.getString("id");
        PendingFile file = pendingFiles.remove(id);
        if (file != null) {
            try { file.stream.close(); } catch (Exception ignored) { }
            try {
                if (file.uri != null) getContext().getContentResolver().delete(file.uri, null, null);
                if (file.file != null) file.file.delete();
            } catch (Exception ignored) { }
        }
        call.resolve();
    }
}
`;
writeFileSync(pluginPath, pluginSource);

const discoveryTemplatePath = resolve('scripts/LobDiscoveryPlugin.java.template');
if (!existsSync(discoveryTemplatePath)) {
  console.error('The Android local-discovery plugin template is missing.');
  process.exit(1);
}
const discoveryPluginPath = resolve(pluginDir, 'LobDiscoveryPlugin.java');
const discoveryPluginSource = readFileSync(discoveryTemplatePath, 'utf8')
  .replaceAll('__PACKAGE_NAME__', packageName);
writeFileSync(discoveryPluginPath, discoveryPluginSource);

const missingRegistrations = ['LobStoragePlugin.class', 'LobDiscoveryPlugin.class']
  .filter((pluginClass) => !activity.includes(pluginClass));
if (missingRegistrations.length) {
  // Capacitor 9's generated MainActivity already overrides onCreate() to
  // enable edge-to-edge. Register our plugin immediately BEFORE super.onCreate
  // so BridgeActivity includes it when it initializes the native bridge.
  if (!activity.includes('import android.os.Bundle;')) {
    activity = activity.replace(/(package\s+[\w.]+;\s*)/, '$1\nimport android.os.Bundle;\n');
  }

  const superOnCreate = activity.match(/(^[ \t]*)super\.onCreate\(\s*([\w]+)\s*\)\s*;/m);
  if (superOnCreate) {
    const indent = superOnCreate[1];
    activity = activity.replace(
      superOnCreate[0],
      `${missingRegistrations.map((pluginClass) => `${indent}registerPlugin(${pluginClass});`).join('\n')}\n${superOnCreate[0]}`
    );
  } else {
    // Older/minimal Capacitor templates may have an empty MainActivity class.
    // Add an onCreate override without replacing any existing class contents.
    const classOpening = /public\s+class\s+MainActivity\s+extends\s+BridgeActivity\s*\{/;
    const classMatch = activity.match(classOpening);
    if (!classMatch) {
      throw new Error('Could not locate the MainActivity class extending BridgeActivity.');
    }
    const insertionPoint = classMatch.index + classMatch[0].length;
    const method = `\n    @Override\n    protected void onCreate(Bundle savedInstanceState) {\n        ${missingRegistrations.map((pluginClass) => `registerPlugin(${pluginClass});`).join('\n        ')}\n        super.onCreate(savedInstanceState);\n    }\n`;
    activity = activity.slice(0, insertionPoint) + method + activity.slice(insertionPoint);
  }

  for (const pluginClass of ['LobStoragePlugin.class', 'LobDiscoveryPlugin.class']) {
    if (!activity.includes(`registerPlugin(${pluginClass});`)) {
      throw new Error(`Could not add ${pluginClass} registration to MainActivity.java.`);
    }
  }
  writeFileSync(mainActivityPath, activity);
}

console.log('Android permissions and LobStorage download support are ready.');
