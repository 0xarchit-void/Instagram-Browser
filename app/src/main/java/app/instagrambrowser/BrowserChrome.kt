package app.instagrambrowser

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.DocumentsContract
import android.view.View
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView
import androidx.activity.result.contract.ActivityResultContracts

internal class BrowserChrome(
    private val activity: MainActivity,
    private val page: () -> BrowserPage?
) {
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var chooserOpen = false
    private var chooserPage: BrowserPage? = null
    private var permission: PermissionRequest? = null
    private var permissionPage: BrowserPage? = null
    private var permissionDialog: AlertDialog? = null
    private var androidPermissionOpen = false

    private val picker = activity.registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        chooserOpen = false
        val callback = fileCallback
        val requestedPage = chooserPage
        fileCallback = null
        chooserPage = null
        val uris = if (result.resultCode == Activity.RESULT_OK && requestedPage != null && requestedPage == page()) {
            WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
                ?.filter { uri ->
                    uri.scheme == "content" && DocumentsContract.isDocumentUri(activity, uri) &&
                        activity.checkUriPermission(uri, android.os.Process.myPid(), android.os.Process.myUid(),
                            Intent.FLAG_GRANT_READ_URI_PERMISSION) == PackageManager.PERMISSION_GRANTED
                }?.toTypedArray()?.takeIf { it.isNotEmpty() }
        } else null
        callback?.onReceiveValue(uris)
    }

    private val androidPermissions = activity.registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        androidPermissionOpen = false
        val request = permission ?: return@registerForActivityResult
        finishPermission(request)
    }

    fun clientFor(attached: WebView, active: () -> Boolean): WebChromeClient = object : WebChromeClient() {
        override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            if (view !== attached || !active()) {
                callback.onReceiveValue(null)
                return true
            }
            return chooseFiles(callback, params)
        }

        override fun onPermissionRequest(request: PermissionRequest) {
            if (active()) requestPermission(request) else request.deny()
        }

        override fun onPermissionRequestCanceled(request: PermissionRequest) = cancelPermission(request)

        override fun onShowCustomView(view: View, callback: CustomViewCallback) {
            if (!active() || page() == null) callback.onCustomViewHidden()
            else activity.enterFullscreen(view, callback)
        }

        override fun onHideCustomView() {
            if (active()) activity.exitFullscreen()
        }
    }

    private fun chooseFiles(
        callback: ValueCallback<Array<Uri>>,
        params: WebChromeClient.FileChooserParams
    ): Boolean {
        val source = page()
        if (source == null || chooserOpen || params.mode !in listOf(WebChromeClient.FileChooserParams.MODE_OPEN, WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE)) {
            callback.onReceiveValue(null)
            return true
        }
        val types = params.acceptTypes.flatMap { it.split(',') }.map { it.trim() }
            .filter { mediaType.matches(it) }.distinct()
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = types.singleOrNull() ?: "*/*"
            if (types.size > 1) putExtra(Intent.EXTRA_MIME_TYPES, types.toTypedArray())
            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE)
        }
        fileCallback = callback
        chooserPage = source
        chooserOpen = true
        try {
            picker.launch(intent)
        } catch (_: android.content.ActivityNotFoundException) {
            chooserOpen = false
            chooserPage = null
            fileCallback = null
            callback.onReceiveValue(null)
        }
        return true
    }

    private fun requestPermission(request: PermissionRequest) {
        val source = page()
        if (source == null || !matchesOrigin(request, source) || permission != null || androidPermissionOpen ||
            request.resources.isEmpty() || request.resources.any { it !in mediaPermissions }) {
            request.deny()
            return
        }
        permission = request
        permissionPage = source
        val requested = request.resources.mapNotNull(mediaPermissions::get).distinct()
        val label = when {
            requested.size == 2 -> "camera and microphone"
            requested.first() == Manifest.permission.CAMERA -> "camera"
            else -> "microphone"
        }
        permissionDialog = AlertDialog.Builder(activity)
            .setMessage("Allow Instagram to use your $label on this page?")
            .setNegativeButton("Deny") { _, _ -> denyPermission() }
            .setPositiveButton("Continue") { _, _ ->
                if (permission !== request || page() != source) {
                    denyPermission()
                    return@setPositiveButton
                }
                val missing = requested.filter { activity.checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
                if (missing.isEmpty()) {
                    finishPermission(request)
                } else {
                    androidPermissionOpen = true
                    androidPermissions.launch(missing.toTypedArray())
                }
            }
            .setOnCancelListener { denyPermission() }
            .setOnDismissListener { permissionDialog = null }
            .show()
    }

    private fun cancelPermission(request: PermissionRequest) {
        if (permission === request) {
            permission = null
            permissionPage = null
            permissionDialog?.dismiss()
        }
    }

    private fun finishPermission(request: PermissionRequest) {
        val source = permissionPage
        permission = null
        permissionPage = null
        if (source == null || source != page() || !matchesOrigin(request, source)) {
            request.deny()
            return
        }
        val granted = request.resources.filter { resource ->
            mediaPermissions[resource]?.let { activity.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED } == true
        }
        if (granted.isEmpty()) request.deny() else request.grant(granted.toTypedArray())
    }

    private fun matchesOrigin(request: PermissionRequest, source: BrowserPage) =
        SiteRules.hasWebIntegrations(request.origin) && SiteRules.origin(source.uri) == SiteRules.origin(request.origin)

    private fun denyPermission() {
        val request = permission
        permission = null
        permissionPage = null
        request?.deny()
    }

    fun reset() {
        val callback = fileCallback
        fileCallback = null
        chooserPage = null
        callback?.onReceiveValue(null)
        denyPermission()
        permissionDialog?.dismiss()
    }

    companion object {
        private val mediaPermissions = mapOf(
            PermissionRequest.RESOURCE_VIDEO_CAPTURE to Manifest.permission.CAMERA,
            PermissionRequest.RESOURCE_AUDIO_CAPTURE to Manifest.permission.RECORD_AUDIO
        )
        private val mediaType = Regex("[a-zA-Z0-9.+_-]+/(?:[a-zA-Z0-9.+_-]+|\\*)")
    }
}
