package club.exampleapp.caldaver;

import android.Manifest;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;

import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;

import club.exampleapp.caldaver.notifications.CaldaverNotificationsPlugin;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    private final ActivityResultLauncher<String[]> permissionLauncher =
            registerForActivityResult(new ActivityResultContracts.RequestMultiplePermissions(), result -> {});

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(CaldaverInstancePlugin.class);
        registerPlugin(CaldaverNotificationsPlugin.class);
        super.onCreate(savedInstanceState);

        if (checkSelfPermission(Manifest.permission.READ_CALENDAR) != PackageManager.PERMISSION_GRANTED) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                permissionLauncher.launch(new String[]{
                        Manifest.permission.READ_CALENDAR,
                        Manifest.permission.POST_NOTIFICATIONS
                });
            } else {
                permissionLauncher.launch(new String[]{Manifest.permission.READ_CALENDAR});
            }
        }

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                Bridge bridge = getBridge();
                android.webkit.WebView web = bridge != null ? bridge.getWebView() : null;
                if (web == null) {
                    finish();
                    return;
                }
                // [F-09] Let the web layer close open dialogs/popups first;
                // only step history (or exit at root) when nothing consumed
                // the press. The callback runs on the UI thread.
                web.evaluateJavascript(
                        "window.CaldaverAndroidBack && window.CaldaverAndroidBack.consumeBack() === true",
                        result -> {
                            if ("true".equals(result)) {
                                return;
                            }
                            if (web.canGoBack()) {
                                web.goBack();
                            } else {
                                finish();
                            }
                        });
            }
        });
    }
}