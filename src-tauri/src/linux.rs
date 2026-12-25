//! What the page needs to know about a Linux computer to say how to add a missing decoder: which family
//! of distributions it belongs to (so which package manager), and whether this is the AppImage, which
//! can't use the decoders installed on the computer.

use serde::Serialize;

#[derive(Serialize, Default)]
pub struct About {
    /// "debian", "fedora", "suse", "arch", or "" when unknown.
    family: &'static str,
    appimage: bool,
}

#[tauri::command]
pub fn linux_about() -> About {
    let text = std::fs::read_to_string("/etc/os-release")
        .or_else(|_| std::fs::read_to_string("/usr/lib/os-release"))
        .unwrap_or_default();
    About { family: family(&text), appimage: std::env::var_os("APPIMAGE").is_some() }
}

/// From os-release's `ID`, then `ID_LIKE` ("ubuntu debian"), whose first known name wins.
fn family(os_release: &str) -> &'static str {
    let value = |key: &str| {
        let line = os_release.lines().find_map(|l| l.trim().strip_prefix(key)?.strip_prefix('='))?;
        Some(line.trim_matches(['"', '\'']).to_lowercase())
    };
    let names = format!("{} {}", value("ID").unwrap_or_default(), value("ID_LIKE").unwrap_or_default());
    names
        .split_whitespace()
        .find_map(|n| match n {
            "debian" | "ubuntu" | "linuxmint" | "pop" => Some("debian"),
            "fedora" | "rhel" | "centos" => Some("fedora"),
            "arch" | "manjaro" => Some("arch"),
            n if n == "suse" || n.starts_with("opensuse") => Some("suse"),
            _ => None,
        })
        .unwrap_or("")
}

#[cfg(test)]
mod tests {
    use super::family;

    #[test]
    fn families() {
        assert_eq!(family("NAME=\"Ubuntu\"\nVERSION_ID=\"24.04\"\nID=ubuntu\nID_LIKE=debian\n"), "debian");
        assert_eq!(family("ID=zorin\nID_LIKE=\"ubuntu debian\"\n"), "debian");
        assert_eq!(family("NAME=\"Fedora Linux\"\nID=fedora\n"), "fedora");
        assert_eq!(family("ID=\"rocky\"\nID_LIKE=\"rhel centos fedora\"\n"), "fedora");
        assert_eq!(family("ID=\"opensuse-tumbleweed\"\nID_LIKE=\"opensuse suse\"\n"), "suse");
        assert_eq!(family("ID=endeavouros\nID_LIKE='arch'\n"), "arch");
        assert_eq!(family("ID=nixos\nVERSION_ID=\"25.11\"\n"), "");
        assert_eq!(family(""), "");
    }
}
