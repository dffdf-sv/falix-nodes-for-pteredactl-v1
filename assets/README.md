# Blueprint bundle asset

Upload the supplied extension collection ZIP to this folder and name it exactly:

`blueprint-bundle.zip`

Use GitHub's **Add file → Upload files** action from the repository root, choose the `assets/` folder, and commit the uploaded file to `main`.

The installer expects the collection archive SHA-256 to be:

`9d9400a3970da6173fb42be7b2e01f23d2f20c19f9a747092fae7e27575bfef9`

If the uploaded ZIP has a different checksum, do not change the installer checksum blindly. Verify that it is the intended collection first.

After the ZIP is present, install from the Oracle VM with:

```bash
curl -fsSL https://raw.githubusercontent.com/dffdf-sv/falix-nodes-for-pteredactl-v1/main/scripts/install-blueprint-bundle.sh | sudo bash
```
