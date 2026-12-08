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
    private val page: () -> Uri?
) : WebChromeClient() {
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var chooserOpen = false
    private var chooserPage: Uri? = null
    private var permission: PermissionRequest? = null
    private var permissionDialog: AlertDialog? = null
    private var androidPermissionOpen = false

    private val picker = activity.registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        chooserOpen = false
        val callback = fileCallback
        val requestedPage = chooserPage
        fileCallback = null
        chooserPage = null
        val uris = if (result.resultCode == Activity.RESULT_OK && requestedPage != null && requestedPage == page()) {
            FileChooserParams.parseResult(result.resultCode, result.data)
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
        permission = null
        grantIfAllowed(request)
    }

    override fun onShowFileChooser(
        webView: WebView,
        callback: ValueCallback<Array<Uri>>,
        params: FileChooserParams
    ): Boolean {
        val source = page()
        if (source == null || chooserOpen || params.mode !in listOf(FileChooserParams.MODE_OPEN, FileChooserParams.MODE_OPEN_MULTIPLE)) {
            callback.onReceiveValue(null)
            return true
        }
        val types = params.acceptTypes.flatMap { it.split(',') }.map { it.trim() }
            .filter { mediaType.matches(it) }.distinct()
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = types.singleOrNull() ?: "*/*"
            if (types.size > 1) putExtra(Intent.EXTRA_MIME_TYPES, types.toTypedArray())
            putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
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

    override fun onPermissionRequest(request: PermissionRequest) {
        if (!matchesCurrentPage(request) || permission != null || androidPermissionOpen ||
            request.resources.isEmpty() || request.resources.any { it !in mediaPermissions }) {
            request.deny()
            return
        }
        permission = request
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
                val missing = requested.filter { activity.checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
                if (missing.isEmpty()) {
                    permission = null
                    grantIfAllowed(request)
                } else {
                    androidPermissionOpen = true
                    androidPermissions.launch(missing.toTypedArray())
                }
            }
            .setOnCancelListener { denyPermission() }
            .setOnDismissListener { permissionDialog = null }
            .show()
    }

    override fun onPermissionRequestCanceled(request: PermissionRequest) {
        if (permission === request) {
            permission = null
            permissionDialog?.dismiss()
        }
    }

    private fun grantIfAllowed(request: PermissionRequest) {
        if (!matchesCurrentPage(request)) {
            request.deny()
            return
        }
        val granted = request.resources.filter { resource ->
            mediaPermissions[resource]?.let { activity.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED } == true
        }
        if (granted.isEmpty()) request.deny() else request.grant(granted.toTypedArray())
    }

    private fun matchesCurrentPage(request: PermissionRequest): Boolean {
        val current = page() ?: return false
        return SiteRules.hasWebIntegrations(request.origin) && SiteRules.origin(current) == SiteRules.origin(request.origin)
    }

    private fun denyPermission() {
        val request = permission
        permission = null
        request?.deny()
    }

    override fun onShowCustomView(view: View, callback: CustomViewCallback) {
        if (page() == null) callback.onCustomViewHidden() else activity.enterFullscreen(view, callback)
    }

    override fun onHideCustomView() = activity.exitFullscreen()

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
