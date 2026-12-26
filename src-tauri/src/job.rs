// Programs an agent or a check starts belong to one group, so ending it ends all of them.
// Windows also ends the group when NeoVan itself is gone, even after a crash.
#[cfg(windows)]
mod sys {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::{
        Foundation::{CloseHandle, HANDLE},
        System::JobObjects::{AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
            TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE},
    };

    pub struct Job(HANDLE);
    // SAFETY: the handle belongs to the process, not to a thread, and only Drop closes it.
    unsafe impl Send for Job {}
    unsafe impl Sync for Job {}

    impl Job {
        fn limit(&self, flags: u32) -> bool {
            // SAFETY: a zeroed structure is valid here, and the size is its own.
            unsafe {
                let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                info.BasicLimitInformation.LimitFlags = flags;
                SetInformationJobObject(self.0, JobObjectExtendedLimitInformation, (&raw const info).cast(), size_of_val(&info) as u32) != 0
            }
        }

        pub fn of(child: &std::process::Child) -> Option<Self> {
            // SAFETY: no name and default rights. The child is alive or its handle still open.
            unsafe {
                let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if handle.is_null() { return None; }
                let job = Self(handle);
                (job.limit(JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE) && AssignProcessToJobObject(handle, child.as_raw_handle()) != 0).then_some(job)
            }
        }

        pub fn kill(&self) {
            // SAFETY: the handle is open for as long as the value lives.
            unsafe { TerminateJobObject(self.0, 1); }
        }

        // The command ended by itself. What it left running on purpose may stay.
        pub fn release(self) { self.limit(0); }
    }

    pub fn runs(pid: u32) -> bool {
        use windows_sys::Win32::System::Threading::{GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
        const ALIVE: u32 = 259;
        // SAFETY: the handle is closed here, and the code is written into a local value.
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() { return std::io::Error::last_os_error().raw_os_error() == Some(5); }
            let mut code = 0;
            let known = GetExitCodeProcess(handle, &mut code) != 0;
            CloseHandle(handle);
            !known || code == ALIVE
        }
    }

    impl Drop for Job {
        fn drop(&mut self) {
            // SAFETY: closed once, here.
            unsafe { CloseHandle(self.0); }
        }
    }
}

#[cfg(not(windows))]
mod sys {
    pub struct Job;
    pub fn runs(_: u32) -> bool { true }
    impl Job {
        pub fn of(_: &std::process::Child) -> Option<Self> { None }
        pub fn kill(&self) {}
        pub fn release(self) {}
    }
}

pub use sys::{runs, Job};

// A program with everything it starts.
pub struct Tree { child: std::process::Child, job: Option<Job> }

impl Tree {
    pub fn new(child: std::process::Child) -> Self { Self { job: Job::of(&child), child } }
    pub fn kill(&mut self) {
        if let Some(job) = &self.job { job.kill(); }
        let _ = self.child.kill();
    }
}

impl std::ops::Deref for Tree {
    type Target = std::process::Child;
    fn deref(&self) -> &Self::Target { &self.child }
}
impl std::ops::DerefMut for Tree {
    fn deref_mut(&mut self) -> &mut Self::Target { &mut self.child }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::{fs, os::windows::process::CommandExt, process::{Command, Stdio}, time::Duration};

    // A shell that starts another program, which then writes a file again and again.
    fn nested(dir: &std::path::Path) -> std::process::Child {
        fs::write(dir.join("inner.ps1"), "1..200 | % { Add-Content beat.txt x; Start-Sleep -Milliseconds 100 }").unwrap();
        Command::new("powershell.exe").current_dir(dir).creation_flags(0x08000000)
            .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", "powershell -NoProfile -ExecutionPolicy Bypass -File inner.ps1"])
            .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap()
    }

    #[test]
    fn stopping_a_program_ends_what_it_started() {
        let dir = tempfile::tempdir().unwrap();
        let beat = || fs::metadata(dir.path().join("beat.txt")).map(|m| m.len()).unwrap_or(0);
        let mut tree = Tree::new(nested(dir.path()));
        for _ in 0..300 {
            if beat() > 0 { break; }
            std::thread::sleep(Duration::from_millis(100));
        }
        assert!(beat() > 0, "the inner program did not start");
        tree.kill();
        let _ = tree.wait();
        std::thread::sleep(Duration::from_millis(300));
        let last = beat();
        std::thread::sleep(Duration::from_millis(800));
        assert_eq!(beat(), last);
    }
}
