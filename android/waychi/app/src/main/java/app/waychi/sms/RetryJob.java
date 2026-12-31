package app.waychi.sms;

import android.app.job.JobParameters;
import android.app.job.JobService;

/** Sends queued deposits once the phone is online again. */
public class RetryJob extends JobService {
    static final int ID = 7101;

    @Override
    public boolean onStartJob(JobParameters params) {
        new Thread(() -> {
            boolean empty = new Forwarder(this).flush();
            jobFinished(params, !empty);
        }).start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        return true;
    }
}
