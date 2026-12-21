package com.justnotes.app;

import android.app.ActivityManager;
import android.content.Context;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Exposes real Android physical RAM metrics via ActivityManager so the UI can
 * lock out high-memory local LLM tiers on 3 GB / 4 GB devices.
 */
@CapacitorPlugin(name = "DeviceRam")
public class DeviceRamPlugin extends Plugin {

    @PluginMethod
    public void getMemoryInfo(PluginCall call) {
        try {
            Context context = getContext();
            ActivityManager activityManager =
                (ActivityManager) context.getSystemService(Context.ACTIVITY_SERVICE);

            if (activityManager == null) {
                call.reject("ActivityManager unavailable");
                return;
            }

            ActivityManager.MemoryInfo info = new ActivityManager.MemoryInfo();
            activityManager.getMemoryInfo(info);

            double totalMb = info.totalMem / (1024.0 * 1024.0);
            double availMb = info.availMem / (1024.0 * 1024.0);
            double totalGb = totalMb / 1024.0;
            boolean isLowRamDevice = activityManager.isLowRamDevice();

            JSObject ret = new JSObject();
            ret.put("totalBytes", info.totalMem);
            ret.put("availBytes", info.availMem);
            ret.put("thresholdBytes", info.threshold);
            ret.put("totalMb", Math.round(totalMb));
            ret.put("availMb", Math.round(availMb));
            ret.put("totalGb", Math.round(totalGb * 100.0) / 100.0);
            ret.put("isLowRamDevice", isLowRamDevice);
            ret.put("lowMemory", info.lowMemory);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Failed to read device memory info: " + e.getMessage(), e);
        }
    }
}
