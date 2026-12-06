package com.unkernel.mobile;

import android.content.Context;
import android.content.res.AssetManager;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

final class AssetInstaller {

    private static final String VERSION = "10";

    private AssetInstaller() {
    }

    static void install(Context context, File root) throws IOException {
        File stamp = new File(root, ".assets-version");
        if (stamp.isFile() && VERSION.equals(readText(stamp))) return;

        deleteContents(root);
        if (!root.isDirectory() && !root.mkdirs()) {
            throw new IOException("cannot create " + root);
        }

        AssetManager assets = context.getAssets();
        unzip(assets.open("node/app.zip"), root);
        try (InputStream in = assets.open("node/debian.erofs");
             OutputStream out = new BufferedOutputStream(new FileOutputStream(new File(root, "debian.erofs")), 1 << 16)) {
            copy(in, out);
        }
        writeText(stamp, VERSION);
    }

    private static void unzip(InputStream raw, File root) throws IOException {
        String base = root.getCanonicalPath() + File.separator;
        try (ZipInputStream zip = new ZipInputStream(new BufferedInputStream(raw, 1 << 16))) {
            ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
                File target = new File(root, entry.getName());
                if (!target.getCanonicalPath().startsWith(base)) {
                    throw new IOException("bad zip entry: " + entry.getName());
                }
                if (entry.isDirectory()) {
                    if (!target.isDirectory() && !target.mkdirs()) {
                        throw new IOException("cannot create " + target);
                    }
                    continue;
                }
                File parent = target.getParentFile();
                if (parent != null && !parent.isDirectory() && !parent.mkdirs()) {
                    throw new IOException("cannot create " + parent);
                }
                try (OutputStream out = new BufferedOutputStream(new FileOutputStream(target), 1 << 16)) {
                    copy(zip, out);
                }
            }
        }
    }

    private static void copy(InputStream in, OutputStream out) throws IOException {
        byte[] buffer = new byte[1 << 16];
        int read;
        while ((read = in.read(buffer)) != -1) {
            out.write(buffer, 0, read);
        }
    }

    private static String readText(File file) throws IOException {
        try (InputStream in = new FileInputStream(file)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            copy(in, out);
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    private static void writeText(File file, String text) throws IOException {
        try (OutputStream out = new FileOutputStream(file)) {
            out.write(text.getBytes(StandardCharsets.UTF_8));
        }
    }

    // Everything in root comes from the APK except "data", which holds the guest
    // image and must survive app updates.
    private static void deleteContents(File root) {
        File[] children = root.listFiles();
        if (children == null) return;
        for (File child : children) {
            if ("data".equals(child.getName())) continue;
            deleteTree(child);
        }
    }

    private static void deleteTree(File file) {
        if (!file.exists()) return;
        File[] children = file.listFiles();
        if (children != null) {
            for (File child : children) deleteTree(child);
        }
        //noinspection ResultOfMethodCallIgnored
        file.delete();
    }
}
