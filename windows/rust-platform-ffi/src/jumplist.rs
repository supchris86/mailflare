//! Post: the taskbar jump list (Windows) — right-click Post on the taskbar or in Start for New email, New event and
//! New contact. Each task starts Post with a `czlmail://new/...` link; a running Post gets it through the single-instance
//! hand-off and opens the right screen.
//!
//! No AppUserModelID is set: the list belongs to the process's own taskbar identity, the same one its window and
//! pinned button use. The work runs on a short-lived thread of its own with COM in a single-threaded apartment, so it
//! never touches the COM state of the window thread.

use windows::Win32::Storage::EnhancedStorage::PKEY_Title;
use windows::Win32::System::Com::StructuredStorage::{PROPVARIANT, PropVariantClear};
use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx, CoUninitialize};
use windows::Win32::System::Variant::VT_LPWSTR;
use windows::Win32::UI::Shell::Common::{IObjectArray, IObjectCollection};
use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;
use windows::Win32::UI::Shell::{DestinationList, EnumerableObjectCollection, ICustomDestinationList, IShellLinkW, SHStrDupW, ShellLink};
use windows::core::{HSTRING, Interface};

/// One task in the list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Task {
    /// The name shown in the list.
    pub title: String,
    /// Command-line arguments Post is started with.
    pub args: String,
    /// Icon index inside the executable (0 = the app icon).
    pub icon_index: i32,
}

/// Replaces the jump list's tasks. `exe` is Post's own executable. Blocks until done (a few milliseconds).
pub fn set_tasks(exe: &str, tasks: &[Task]) -> Result<(), String> {
    let exe = exe.to_owned();
    let tasks = tasks.to_vec();
    std::thread::spawn(move || {
        // SAFETY: called once on this new thread before any COM use; balanced by CoUninitialize below when it succeeded.
        let init = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) };
        let result = build(&exe, &tasks).map_err(|e| e.to_string());
        if init.is_ok() {
            // SAFETY: every COM object made by `build` was dropped when it returned.
            unsafe { CoUninitialize() };
        }
        result
    })
    .join()
    .unwrap_or_else(|_| Err("jump list thread panicked".to_owned()))
}

fn build(exe: &str, tasks: &[Task]) -> windows::core::Result<()> {
    let exe = HSTRING::from(exe);
    // SAFETY: plain COM calls on interfaces created here, on a thread with COM initialised; every pointer passed is a
    // live local (HSTRING, PROPVARIANT, PROPERTYKEY constant) that outlives the call.
    unsafe {
        let list: ICustomDestinationList = CoCreateInstance(&DestinationList, None, CLSCTX_INPROC_SERVER)?;
        let mut slots = 0u32;
        let _removed: IObjectArray = list.BeginList(&mut slots)?;
        let collection: IObjectCollection = CoCreateInstance(&EnumerableObjectCollection, None, CLSCTX_INPROC_SERVER)?;
        for task in tasks {
            let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
            let title = HSTRING::from(task.title.as_str());
            link.SetPath(&exe)?;
            link.SetArguments(&HSTRING::from(task.args.as_str()))?;
            link.SetIconLocation(&exe, task.icon_index)?;
            link.SetDescription(&title)?;
            // A task's visible name is the link's title property.
            let store: IPropertyStore = link.cast()?;
            let mut value = PROPVARIANT::default();
            (*value.Anonymous.Anonymous).vt = VT_LPWSTR;
            (*value.Anonymous.Anonymous).Anonymous.pwszVal = SHStrDupW(&title)?;
            let written = store.SetValue(&PKEY_Title, &value).and_then(|()| store.Commit());
            // Frees the string SHStrDupW allocated.
            let _ = PropVariantClear(&mut value);
            written?;
            collection.AddObject(&link)?;
        }
        let array: IObjectArray = collection.cast()?;
        list.AddUserTasks(&array)?;
        list.CommitList()
    }
}
